package expo.modules.svelteengine

import kotlin.system.exitProcess

/**
 * Plain-JVM check of what a header and a sheet decide from measurements that are not there yet (`ChromeRules`, SPEC.md "Native screens, Android"):
 * the first layout of a screen runs detached, where the window reports no insets and the stack around a sheet may not have a size.
 * The numbers are the OVH emulator's (1080x2400 at 420 dpi, a 128 px status bar, a 2169 px pane under the tab bar, a 2273 px sheet box).
 * Usage: ChromeRulesCheck <EngineHeader.kt> <EngineSheet.kt> <EngineStack.kt>   (src/test/run.sh)
 */
private var failures = 0
private var checks = 0

private fun expect(name: String, actual: Any?, expected: Any?) {
  checks++
  if (actual != expected) {
    failures++
    System.err.println("FAIL $name\n   got      $actual\n   expected $expected")
  }
}

private fun header() {
  expect("a header the window has reported takes the window's inset", ChromeRules.headerInset(false, 128), 128)
  expect("a header the window has not reported for takes none", ChromeRules.headerInset(false, null), null)
  // The compose sheet of the route-tree lab: its box (2273 px) starts 104 px above its 2169 px stack, so its layout position makes the status bar 232 px.
  expect("a header in a sheet keeps the padding its screen gave it, whatever the window says of its position", ChromeRules.headerInset(true, 232), null)
  expect("a header laid out before the window reported lays out again when it does", ChromeRules.insetStale(-1, 128), true)
  expect("a header that used the window's inset stays", ChromeRules.insetStale(128, 128), false)
  expect("a window that still has no inset leaves the header as it is", ChromeRules.insetStale(-1, null), false)
  expect("an inset that moved lays the header out again", ChromeRules.insetStale(128, 96), true)
  expect("a header in a sheet never has a window inset to be stale against", ChromeRules.insetStale(-1, ChromeRules.headerInset(true, 232)), false)

  // Header title foreground ink: tint colours buttons only (matching iOS UINavigationBar), while titles stay readable surface ink.
  val onLight = 0xFF1C1B1F.toInt()
  val onDark = 0xFFE6E1E5.toInt()
  expect("default light header uses dark title ink", ChromeRules.headerTitleColor(dark = false, hasBackground = false, background = 0), onLight)
  expect("default dark header uses light title ink", ChromeRules.headerTitleColor(dark = true, hasBackground = false, background = 0), onDark)
  expect("explicit white background in dark mode uses dark title ink", ChromeRules.headerTitleColor(dark = true, hasBackground = true, background = 0xFFFFFFFF.toInt()), onLight)
  expect("explicit dark slate background in light mode uses light title ink", ChromeRules.headerTitleColor(dark = false, hasBackground = true, background = 0xFF161E27.toInt()), onDark)
  expect("translucent/transparent custom background falls back to system dark/light surface ink", ChromeRules.headerTitleColor(dark = false, hasBackground = true, background = 0x00102030), onLight)
  expect("mutation: brand tint blue (#0085FF) is never returned as header title ink", ChromeRules.headerTitleColor(dark = false, hasBackground = true, background = 0xFFFFFFFF.toInt()) == 0xFF0085FF.toInt(), false)
}

private fun sheet() {
  // The sheet was inserted into a stack with no size (translation 0: the top detent), laid out again at 1252 with the same frame.
  expect("a sheet put at the top detent while the stack had no size moves to its detent once the layout knows it", ChromeRules.sheetMoves(0f, 1252f, false, false), true)
  expect("a sheet at its rest stays for a layout that changed nothing", ChromeRules.sheetMoves(1252f, 1252f, false, false), false)
  expect("a sheet whose own frame changed is put at its rest again", ChromeRules.sheetMoves(1252f, 1252f, true, false), true)
  expect("a sheet whose rest moved under it (the window reported the status bar) is put at the new one", ChromeRules.sheetMoves(1252f, 1228f, false, false), true)

  // A sheet at its 50 % detent (rest 1252), dragged to the top one (rest 0) and released: the settle ends at 0 and the rest is 0.
  expect("a layout after a settle to another detent finds the sheet at its rest and leaves it", ChromeRules.sheetMoves(0f, 0f, false, false), false)
  // The same sheet, a predictive back gesture on it (translation rest + progress * height * 0.25, here 40 % of a 2273 px box), a layout of its content in the middle.
  val gesture = 0f + 0.4f * 2273f * 0.25f
  expect("a layout during a predictive back does not move the sheet", ChromeRules.sheetMoves(gesture, 0f, false, true), false)
  expect("a layout during a predictive back does not move the sheet, whatever its frame did", ChromeRules.sheetMoves(gesture, 0f, true, true), false)
  expect("a layout during the animation that cancels the gesture does not move the sheet", ChromeRules.sheetMoves(57f, 0f, false, true), false)
  expect("a layout during a drag or its settle does not move the sheet", ChromeRules.sheetMoves(640f, 1252f, true, true), false)
  expect("a layout after the cancel animation ended finds the sheet at its rest", ChromeRules.sheetMoves(0f, 0f, false, false), false)
}

/**
 * A settle goes to a detent, whose place a layout can move meanwhile (#118): the report's 800 px box, resized to 600 px half way through the 220 ms. The sheet is released at 300 px and goes to the
 * half detent, at 400 px of the 800 px box and 300 px of the 600 px one; the curve (a decelerating one of factor 1.5) is 87.5 % of the way at half the time.
 */
private fun detentSettle() {
  val half = 0.875f
  expect("the settle starts where the sheet was released", ChromeRules.settleAt(300f, 400f, 0f), 300f)
  expect("half way through, with nothing resized, it is at 387.5", ChromeRules.settleAt(300f, 400f, half), 387.5f)
  expect("it ends at the detent's place", ChromeRules.settleAt(300f, 400f, 1f), 400f)
  expect("a window resized to 600 px moves the half detent to 300: the next frame is at the new place", ChromeRules.settleAt(300f, 300f, half), 300f)
  expect("and the end is the place the detent has by then, not the 400 px it had when the settle started", ChromeRules.settleAt(300f, 300f, 1f), 300f)
  expect("a window that grew puts the end at the detent's new place too", ChromeRules.settleAt(300f, 500f, 1f), 500f)
}

/** #185: Toolbar center 36 dp segmented controls expand to >= 48x48 dp clamped inside the 56 dp bar row without overlapping siblings. */
private fun toolbarCenterTargets() {
  val density = 2.625f // 420 dpi (OVH emulator / Galaxy A16 class)
  val minPx = (48f * density + 0.5f).toInt() // 126 px
  val barH = (56f * density + 0.5f).toInt()  // 147 px
  val barL = 0
  val barT = 2100
  val barR = 1080
  val barB = barT + barH
  val out = IntArray(4)

  // "List" segment: 46x36 dp centered vertically inside 56 dp row, right sibling "Grid" starts at x = 521
  val listW = (46f * density + 0.5f).toInt() // 121 px
  val pillH = (36f * density + 0.5f).toInt() // 95 px
  val pillT = barT + (barH - pillH) / 2
  val listL = 400
  val listR = listL + listW
  ChromeRules.expandToolbarTarget(listL, pillT, listR, pillT + pillH, barL, barT, barR, barB, minPx, hasLeftSibling = false, hasRightSibling = true, out = out)
  expect("List segment expanded width >= 48 dp", out[2] - out[0] >= minPx, true)
  expect("List segment expanded height >= 48 dp", out[3] - out[1] >= minPx, true)
  expect("List segment grows left away from Grid (right edge unchanged)", out[2], listR)
  expect("List segment stays inside toolbar row vertically", out[1] >= barT && out[3] <= barB, true)

  // "Grid" segment: 49x36 dp right of "List"
  val gridW = (49f * density + 0.5f).toInt() // 129 px
  val gridL = listR
  val gridR = gridL + gridW
  ChromeRules.expandToolbarTarget(gridL, pillT, gridR, pillT + pillH, barL, barT, barR, barB, minPx, hasLeftSibling = true, hasRightSibling = false, out = out)
  expect("Grid segment keeps width >= 48 dp", out[2] - out[0], gridW)
  expect("Grid segment expanded height >= 48 dp", out[3] - out[1] >= minPx, true)
  expect("Grid segment does not overlap List (left edge unchanged)", out[0], gridL)
  expect("Grid segment stays inside toolbar row vertically", out[1] >= barT && out[3] <= barB, true)

  // Mutation proof: unexpanded 46x36 dp fails the 48 dp minimum bar
  expect("mutation: unexpanded 46x36 dp fails minPx bar", kotlin.math.min(listW, pillH) < minPx, true)

  // Zero-sized offscreen rect must never be inflated
  ChromeRules.expandToolbarTarget(100, 100, 100, 100, barL, barT, barR, barB, minPx, hasLeftSibling = false, hasRightSibling = false, out = out)
  expect("zero-sized rect stays zero", out[2] - out[0] == 0 && out[3] - out[1] == 0, true)
}

private fun normalized(path: String) = java.io.File(path).readText().replace(Regex("\\s+"), " ")

/** `EngineHeader` asks the window through the rule, and asks for the second layout when it attaches. */
private fun againstHeader(path: String) {
  val text = normalized(path)
  expect("EngineHeader reads the window's inset through ChromeRules.headerInset", text.contains("private fun windowInset(): Int? = ChromeRules.headerInset(inSheet(), SafeArea.top(this))"), true)
  expect("EngineHeader's layout refreshes from it", text.contains("private fun refreshInset() { cachedInset = windowInset() ?: -1 }"), true)
  val attach = text.substringAfter("override fun onAttachedToWindow() {").substringBefore("override fun onDetachedFromWindow()")
  expect("EngineHeader lays out again on attach when the window's inset is not the one it laid out with, pushed screens included", attach.contains("if (ChromeRules.insetStale(cachedInset, windowInset())) requestLayout()"), true)
  expect("EngineHeader no longer picks the first screen of a stack", text.contains("firstOfStack"), false)
  val apply = text.substringAfter("override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {").substringBefore("// Drawing")
  expect("EngineHeader's window dispatch asks the same question", apply.contains("if (ChromeRules.insetStale(before, cachedInset)) requestLayout()"), true)
  expect("EngineHeader applies physical left/right SafeArea insets", text.contains("SafeArea.left(this)") && text.contains("SafeArea.right(this)"), true)
  expect("EngineHeader routes horizontal bounds through ChromeRules.headerSafeSpan", text.contains("ChromeRules.headerSafeSpan(") && text.contains("ChromeRules.headerTitleSpan(") && text.contains("ChromeRules.headerLargeSpan("), true)
  expect("EngineHeader resolves title ink through ChromeRules.headerTitleColor instead of tint", text.contains("ChromeRules.headerTitleColor(dark, hasBackground, background)") && text.contains("build(main, TITLE_SP, 500, titleColor,"), true)
}

/** Landscape cutout + IME extract-UI rules (#204). */
private fun landscapeChromeAndIme(inputPath: String?) {
  val span = IntArray(2)
  val title = IntArray(2)
  val large = IntArray(2)

  // Asymmetric landscape cutout: 120 px on physical left (camera cutout), 48 px on physical right (gesture nav).
  ChromeRules.headerSafeSpan(2400, leftInset = 120, rightInset = 48, out = span)
  expect("safe span leaves physical left cutout untouched", span[0], 120)
  expect("safe span leaves physical right inset untouched", span[1], 2352)

  // LTR: back button on physical left (after cutout), search on physical right (before nav inset).
  expect("LTR back clears left cutout", ChromeRules.headerBackX(span[0], span[1], 144, rtl = false), 120)
  expect("LTR search clears right inset", ChromeRules.headerSearchX(span[0], span[1], 144, rtl = false), 2208)
  expect("LTR slot 0 starts at safeLeft", ChromeRules.headerSlotX(0, span[0], span[1], 100, 144, 0, 144, rtl = false), 120)
  expect("LTR slot 2 clears search and right inset", ChromeRules.headerSlotX(2, span[0], span[1], 100, 144, 0, 144, rtl = false), 2108)
  ChromeRules.headerTitleSpan(span[0], span[1], start = 160, end = 160, rtl = false, out = title)
  expect("LTR title starts after safeLeft + start", title[0], 280)
  expect("LTR title width stays inside physical safe span", title[1], 1912)

  // RTL: physical left cutout STILL bounds x0 on the left; physical right inset STILL bounds back button on the right (never RTL-swapped!).
  expect("RTL back clears physical right inset", ChromeRules.headerBackX(span[0], span[1], 144, rtl = true), 2352 - 144)
  expect("RTL search clears physical left cutout", ChromeRules.headerSearchX(span[0], span[1], 144, rtl = true), 120)
  expect("RTL slot 2 clears search and physical left cutout", ChromeRules.headerSlotX(2, span[0], span[1], 100, 144, 0, 144, rtl = true), 120 + 144)
  ChromeRules.headerTitleSpan(span[0], span[1], start = 160, end = 160, rtl = true, out = title)
  expect("RTL title x0 clears physical left cutout", title[0], 280)
  expect("RTL title width stays bounded", title[1], 1912)

  // Opposite landscape (cutout on physical right = 120, nav on physical left = 48): RTL back button stays on physical right minus 120.
  ChromeRules.headerSafeSpan(2400, leftInset = 48, rightInset = 120, out = span)
  expect("opposite landscape RTL back clears 120px right cutout", ChromeRules.headerBackX(span[0], span[1], 144, rtl = true), 2280 - 144)
  expect("opposite landscape RTL search clears 48px left nav", ChromeRules.headerSearchX(span[0], span[1], 144, rtl = true), 48)

  // Large header inset clamping: zero insets and oversized insets clamp safely without negative width.
  ChromeRules.headerSafeSpan(2400, leftInset = 120, rightInset = 48, out = span)
  ChromeRules.headerLargeSpan(span[0], span[1], pad = 48, out = large)
  expect("large title x clears physical left cutout", large[0], 168)
  expect("large title width subtracts both physical insets and padding", large[1], 2136)
  ChromeRules.headerSafeSpan(100, leftInset = 80, rightInset = 80, out = span)
  ChromeRules.headerLargeSpan(span[0], span[1], pad = 48, out = large)
  expect("oversized physical insets clamp large title width to 0 cleanly", large[1], 0)

  // IME extract UI flag: every returnKey option includes IME_FLAG_NO_EXTRACT_UI while preserving distinct actions.
  for (key in 0..7) {
    val opts = InputRules.imeOptions(key)
    expect("returnKey=$key includes IME_FLAG_NO_EXTRACT_UI", (opts and InputRules.IME_FLAG_NO_EXTRACT_UI) != 0, true)
  }
  expect("returnKey=5 uses IME_ACTION_SEARCH + NO_EXTRACT_UI", InputRules.imeOptions(5), InputRules.IME_ACTION_SEARCH or InputRules.IME_FLAG_NO_EXTRACT_UI)
  if (inputPath != null) {
    val inputText = normalized(inputPath)
    expect("EngineInput routes returnKey updates through InputRules.imeOptions + IME_FLAG_NO_EXTRACT_UI", inputText.contains("InputRules.imeOptions(v.returnKey) or EditorInfo.IME_FLAG_NO_EXTRACT_UI"), true)
    expect("EngineInput enforces IME_FLAG_NO_EXTRACT_UI inside onCreateInputConnection", inputText.contains("outAttrs.imeOptions = outAttrs.imeOptions or EditorInfo.IME_FLAG_NO_EXTRACT_UI"), true)
  }
}

/** `EngineSheet` puts an idle sheet at the rest every layout works out, not only after its own frame changed, and leaves alone a sheet that something else moves. */
private fun againstSheet(path: String) {
  val text = normalized(path)
  val layout = text.substringAfter("override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {").substringBefore("/** The enter transition ended")
  expect("EngineSheet.onLayout moves a sheet by ChromeRules.sheetMoves, from where the sheet is", layout.contains("if (ChromeRules.sheetMoves(translationY, rest, changed, busy)) translationY = rest"), true)
  expect("EngineSheet remembers no rest of its own: a settle, a snap and a move to the rest end at the translation it is compared with", text.contains("restApplied"), false)
  val busy = text.substringAfter("private val busy: Boolean get() = ").substringBefore("override fun onLayout").trim().split(" || ")
  for (term in listOf("dragging", "settler != null", "transitioning", "leaving", "running != null", "gesturing"))
    expect("EngineSheet is busy while its condition is: $term", busy.contains(term), true)
  val attach = text.substringAfter("override fun onAttachedToWindow() {").substringBefore("override fun onDetachedFromWindow()")
  expect("EngineSheet lays out again once attached", attach.contains("requestLayout()"), true)
  expect("EngineSheet lays out again when the window's status bar is not the one its detents were worked out with", text.contains("if (ChromeRules.insetStale(topSeen, stack?.let { SafeArea.top(it) })) requestLayout()"), true)
  // The settle goes to a detent and reads where it is at every frame and at its end (#118), not the place it had when the settle started.
  val settle = text.substringAfter("private fun settleTo(target: Float) {").substringBefore("private companion object")
  expect("EngineSheet's settle finds the detent it goes to when it starts", settle.contains("val index = indexForOffset(target)"), true)
  expect("and animates a fraction of the way to the detent's place now, a frame at a time", settle.contains("ValueAnimator.ofFloat(0f, 1f)") && settle.contains("translationY = ChromeRules.settleAt(from, offsetAt(index), it.animatedValue as Float)"), true)
  expect("its end is the detent's place now", settle.contains("translationY = offsetAt(index)"), true)
  expect("no write of the target the settle started with is left", settle.contains("translationY = target") || settle.contains("ofFloat(translationY, target)"), false)
  expect("what it reports is that detent's", settle.contains("current = index") && settle.contains("NavEvents.detentChange(node.tag, index, fraction)"), true)
}

/** `EngineStack` marks the screen a gesture moves for as long as it holds it: predictive back, and the edge swipe. */
private fun againstStack(path: String) {
  val text = normalized(path)
  val hold = text.substringAfter("private fun holdGesture(s: EngineScreen) {").substringBefore("private fun releaseGesture()")
  expect("EngineStack marks the screen as gesturing when it holds it", hold.contains("s.gesturing = true"), true)
  val release = text.substringAfter("private fun releaseGesture() {").substringBefore("private val backCallback")
  expect("EngineStack clears the mark when it lets the screen go", release.contains("gestureScreen?.let { it.gesturing = false; it.releaseLayer() }"), true)
  val started = text.substringAfter("override fun handleOnBackStarted(backEvent: BackEventCompat) {").substringBefore("override fun handleOnBackProgressed")
  expect("a predictive back holds the screen it moves", started.contains("holdGesture(top)"), true)
  val cancelled = text.substringAfter("override fun handleOnBackCancelled() {").substringBefore("private var backRegistered")
  // The spring goes through the stack's `animate`, which is what sets `running` on the screen, and a sheet is busy while `running != null`. It is the previewed screen that springs back, which is not `top()` when the gesture was abandoned.
  expect("the animation that cancels a predictive back is an animation of the stack (the sheet's layout sees it as running)", cancelled.contains("animate(previewed, 0f, previewed.restY, 1f, 1f, 150L)"), true)
  expect("the spring is marked as the gesture's after it starts: starting it cancels what ran, and that would end it", cancelled.indexOf("animate(previewed, 0f, previewed.restY") in 0 until cancelled.indexOf("springBack = previewed"), true)
}

fun main(args: Array<String>) {
  header()
  sheet()
  detentSettle()
  toolbarCenterTargets()
  if (args.isNotEmpty()) againstHeader(args[0])
  if (args.size > 1) againstSheet(args[1])
  if (args.size > 2) againstStack(args[2])
  landscapeChromeAndIme(if (args.size > 3) args[3] else null)
  if (failures > 0) {
    System.err.println("$failures of $checks checks failed")
    exitProcess(1)
  }
  println("chrome rules: $checks checks passed")
}

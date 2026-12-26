package expo.modules.svelteengine

import java.io.File
import kotlin.system.exitProcess

/**
 * Plain-JVM host checks & mutation proofs for:
 * - #177 (ENG-03): R8 `-keepnames class expo.modules.svelteengine.views.**` and type-safe `Inspect.ownText()`
 * - #181 (ENG-07): `EngineStack` settled covered push screen occlusion (`under.mover = null` before `done()` / `putBack() -> refresh()`),
 *   `EngineScreen.apply` / `EngineTab.apply` preserving hidden a11y flags before early return, and `EngineStack.addChildrenForAccessibility`.
 * - #185 (ENG-11): `EngineToolbar` / `EngineView` / `HitTest` 48x48 dp toolbar center touch target wiring.
 *
 * Usage: InspectAndStackCheck <androidDir>   (src/test/engine.sh)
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

private const val A11Y_AUTO = 0
private const val A11Y_NO_HIDE_DESCENDANTS = 4
private const val VIS_VISIBLE = 0
private const val VIS_OCCLUDED = 2

/** Minimal faithful model of EngineStack push settle + OP_UPDATE_PROPS without nav record 110 (#181). */
private class SimScreen(val title: String, val stops: List<String>) {
  var hidden = false
    private set
  var a11yHidden = false
  var alpha = 1f
  var a11y = A11Y_AUTO
  var vis = VIS_VISIBLE
  var mover: SimScreen? = null
  var transitioning = false
  val isA11yOccluded: Boolean get() = hidden || a11yHidden

  fun setHidden(h: Boolean) {
    if (hidden == h) return
    hidden = h
    alpha = if (h) 0f else 1f
    applyA11y()
    vis = if (h) VIS_OCCLUDED else VIS_VISIBLE
  }

  fun applyA11y() {
    if (a11yHidden || hidden) {
      a11y = A11Y_NO_HIDE_DESCENDANTS
    } else if (a11y == A11Y_NO_HIDE_DESCENDANTS) {
      a11y = A11Y_AUTO
    }
  }

  fun updateCommonPropsWithoutNavRecord(restoreBeforeEarlyReturn: Boolean) {
    // Mirrors Props.applyCommon -> A11y.apply resetting importantForAccessibility to AUTO.
    a11y = A11Y_AUTO
    if (restoreBeforeEarlyReturn) applyA11y()
  }
}

private fun checkStackOcclusionModel() {
  fun runPushSettle(clearMoverBeforeDone: Boolean, refreshInPutBack: Boolean, restoreA11yOnPropUpdate: Boolean): Pair<Boolean, Boolean> {
    val under = SimScreen("Native screens", listOf("Native screens", "Notifications", "Row 3"))
    val top = SimScreen("Screen 1", listOf("Navigate up", "Screen 1", "Screen 1 · row 1"))
    top.transitioning = true
    under.mover = top

    fun refresh() {
      val covered = !top.transitioning
      under.setHidden(under.mover == null && covered)
    }

    fun done() {
      top.transitioning = false
      refresh()
    }

    fun putBack() {
      if (under.mover != null && under.mover !== top) return
      under.mover = null
      if (refreshInPutBack) refresh()
      under.alpha = if (under.hidden) 0f else 1f
    }

    // onAnimationEnd (!cancelled)
    if (clearMoverBeforeDone && under.mover === top) under.mover = null
    done()
    putBack()

    val settleOk = under.hidden && under.alpha == 0f && under.a11y == A11Y_NO_HIDE_DESCENDANTS && under.vis == VIS_OCCLUDED && under.isA11yOccluded

    under.updateCommonPropsWithoutNavRecord(restoreA11yOnPropUpdate)
    val propUpdateOk = under.a11y == A11Y_NO_HIDE_DESCENDANTS
    return settleOk to propUpdateOk
  }

  val (fixedSettle, fixedProp) = runPushSettle(clearMoverBeforeDone = true, refreshInPutBack = true, restoreA11yOnPropUpdate = true)
  expect("settled covered push screen transitions to hidden=true, alpha=0, NO_HIDE_DESCENDANTS, VIS_OCCLUDED", fixedSettle, true)
  expect("OP_UPDATE_PROPS without nav record 110 preserves NO_HIDE_DESCENDANTS", fixedProp, true)

  // Anti-theatre mutation proofs: buggy ordering & skipped restore both fail deterministically.
  val (buggySettle, buggyProp) = runPushSettle(clearMoverBeforeDone = false, refreshInPutBack = false, restoreA11yOnPropUpdate = false)
  expect("mutation: leaving under.mover non-null during done() without putBack refresh leaks covered screen", buggySettle, false)
  expect("mutation: early return before applyA11y() leaks a11y=AUTO on hidden screen", buggyProp, false)
}

/** Pure-JVM model of type-safe ownText() vs broken R8-obfuscated class-name check (#177). */
private sealed class SimView(val runtimeClassName: String)
private class SimEngineText(val text: String, runtimeName: String) : SimView(runtimeName)
private class SimOtherView(runtimeName: String) : SimView(runtimeName)

private fun checkInspectTypeSafetyModel() {
  fun typeSafeOwnText(v: SimView): String? = when (v) {
    is SimEngineText -> v.text
    is SimOtherView -> null
  }
  fun fragileStringOwnText(v: SimView): String? {
    if (!v.runtimeClassName.contains("Text")) return null
    return (v as? SimEngineText)?.text
  }

  // Under R8 minification, EngineText was renamed to "fi0".
  val obfuscatedText = SimEngineText("Hello Galaxy A16", "fi0")
  expect("type-safe ownText succeeds even under R8-obfuscated class name 'fi0'", typeSafeOwnText(obfuscatedText), "Hello Galaxy A16")
  expect("mutation: fragile javaClass.name.contains(\"Text\") returns null on 'fi0'", fragileStringOwnText(obfuscatedText), null)
}

private fun checkSources(androidDir: File) {
  val pro = File(androidDir, "consumer-rules.pro").readText()
  val inspect = File(androidDir, "src/main/java/expo/modules/svelteengine/Inspect.kt").readText()
  val stack = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineStack.kt").readText()
  val screen = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineScreen.kt").readText()
  val tabs = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineTabs.kt").readText()
  val engineView = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineView.kt").readText()
  val hitTest = File(androidDir, "src/main/java/expo/modules/svelteengine/views/HitTest.kt").readText()

  // #177 source pins
  expect("consumer-rules.pro keeps expo.modules.svelteengine.views.** names", Regex("-keep(?:names)?\\s+class\\s+expo\\.modules\\.svelteengine\\.views\\.\\*\\*").containsMatchIn(pro), true)
  expect("Inspect.kt no longer checks javaClass.name.contains(\"Text\")", inspect.contains("javaClass.name.contains(\"Text\")"), false)
  expect("Inspect.kt type-checks is EngineText", inspect.contains("is EngineText ->"), true)
  expect("Inspect.kt type-checks is TextView", inspect.contains("is TextView ->"), true)

  // #181 source pins
  val stripComments = stack.replace(Regex("//[^\\n]*"), "")
  val normStack = stripComments.replace(Regex("\\s+"), " ")
  val systemFn = normStack.substringAfter("private fun system(")
  val onEnd = systemFn.substringAfter("override fun onAnimationEnd(animation: Animator) {").substringBefore("s.running = a")
  val landing = systemFn.substringAfter("s.landing = {").substringBefore("frame(0f)")
  val putBack = systemFn.substringAfter("fun putBack() {").substringBefore("val a = ValueAnimator")
  expect("EngineStack onAnimationEnd clears under.mover before done()", onEnd.indexOf("under.mover = null") in 0 until onEnd.indexOf("done()"), true)
  expect("EngineStack landing clears under.mover before done()", landing.indexOf("under.mover = null") in 0 until landing.indexOf("done()"), true)
  expect("EngineStack putBack refreshes after clearing under.mover", putBack.contains("if (under.parent === this) refresh()"), true)
  expect("EngineStack overrides addChildrenForAccessibility with isA11yOccluded filter", normStack.contains("override fun addChildrenForAccessibility(outChildren: ArrayList<View>)") && normStack.contains("p.isA11yOccluded"), true)

  val normScreen = screen.replace(Regex("\\s+"), " ")
  val screenApply = normScreen.substringAfter("open fun apply(p: NavProps").substringBefore("val changed =")
  expect("EngineScreen.apply calls applyA11y() before early return on !p.seen", screenApply.indexOf("applyA11y()") in 0 until screenApply.indexOf("if (!p.seen) return"), true)

  val normTabs = tabs.replace(Regex("\\s+"), " ")
  val tabApply = normTabs.substringAfter("fun apply(p: NavProps) {").substringBefore("key = p.tabKey")
  expect("EngineTab.apply calls setPaneHidden before early return on !p.tabSeen", tabApply.indexOf("setPaneHidden(!isSelectedPane())") in 0 until tabApply.indexOf("if (!p.tabSeen) return"), true)

  // #185 source pins
  expect("EngineView expands toolbar center a11y bounds via ChromeRules.expandToolbarTarget", engineView.contains("ChromeRules.expandToolbarTarget("), true)
  expect("HitTest resolves expanded toolbar center touch targets", hitTest.contains("parent.findExpandedCenterTarget(px, py)"), true)
}

fun main(args: Array<String>) {
  checkStackOcclusionModel()
  checkInspectTypeSafetyModel()
  if (args.isNotEmpty()) checkSources(File(args[0]))
  if (failures > 0) {
    System.err.println("$failures of $checks checks failed")
    exitProcess(1)
  }
  println("InspectAndStackCheck: $checks checks passed")
}

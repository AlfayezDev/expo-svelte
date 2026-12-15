package expo.modules.svelteengine

import java.io.File

private var checks = 0

private fun expect(what: String, got: Any?, want: Any?) {
  checks++
  if (got != want) error("FAIL [$what]: got=$got want=$want")
}

private fun roundTripAndBounds() {
  val spec = StartupChromeRules.Spec(
    bgColor = 0xFF0E1116.toInt(),
    headerBg = 0xFF141920.toInt(),
    headerTextColor = 0xFFFFFFFF.toInt(),
    headerHeightDp = 84,
    headerTitle = "Inbox\nWithNewline",
    tabBg = 0xFF141920.toInt(),
    tabCount = 4,
    activeTab = 2,
    tabHeightDp = 64,
    isRtl = true,
  )
  val encoded = StartupChromeRules.format(spec)
  val decoded = StartupChromeRules.parse(encoded) ?: error("failed to parse valid encoded manifest")
  expect("bgColor round-trips", decoded.bgColor, spec.bgColor)
  expect("headerBg round-trips", decoded.headerBg, spec.headerBg)
  expect("headerTextColor round-trips", decoded.headerTextColor, spec.headerTextColor)
  expect("headerHeightDp round-trips", decoded.headerHeightDp, 84)
  expect("headerTitle strips newlines", decoded.headerTitle, "InboxWithNewline")
  expect("tabCount round-trips", decoded.tabCount, 4)
  expect("activeTab round-trips", decoded.activeTab, 2)
  expect("tabHeightDp round-trips", decoded.tabHeightDp, 64)
  expect("isRtl round-trips", decoded.isRtl, true)
  expect("shouldShow before first mount", StartupChromeRules.shouldShow(decoded, false), true)
  expect("shouldShow after first mount", StartupChromeRules.shouldShow(decoded, true), false)

  // Clamping & fail-closed rejections
  val clamped = StartupChromeRules.parse(StartupChromeRules.format(StartupChromeRules.Spec(bgColor = 0xFF112233.toInt(), headerHeightDp = 999, tabCount = 99, activeTab = 50, headerTitle = "A".repeat(200))))!!
  expect("headerHeight clamped", clamped.headerHeightDp, StartupChromeRules.MAX_BAR_DP)
  expect("tabCount clamped", clamped.tabCount, StartupChromeRules.MAX_TABS)
  expect("activeTab clamped", clamped.activeTab, StartupChromeRules.MAX_TABS - 1)
  expect("title length clamped", clamped.headerTitle.length, StartupChromeRules.MAX_TITLE_CHARS)

  expect("null rejected", StartupChromeRules.parse(null), null)
  expect("empty rejected", StartupChromeRules.parse(""), null)
  expect("oversize rejected", StartupChromeRules.parse("v=1\nbg=-1\nht=" + "x".repeat(3000)), null)
  expect("wrong version rejected", StartupChromeRules.parse("v=99\nbg=-1"), null)
  expect("invisible empty spec rejected", StartupChromeRules.parse("v=1\nbg=0\nhh=0\ntc=0"), null)
  expect("malformed int rejected", StartupChromeRules.parse("v=1\nbg=notanint"), null)
}

private fun wiring(dir: File) {
  val root = File(dir, "views/EngineRoot.kt").readText()
  expect("EngineRoot shows and dismisses startup chrome", root.contains("fun showStartupChrome") && root.contains("fun dismissStartupChrome"), true)
  val mm = File(dir, "MountingManager.kt").readText()
  expect("MountingManager dismisses startup chrome on first mount", mm.contains("root.dismissStartupChrome()"), true)
  expect("MountingManager exposes boostNow", mm.contains("fun boostNow()"), true)
  val stack = File(dir, "views/EngineStack.kt").readText()
  expect("EngineStack excludes parked keep-alive screens from live()", stack.contains("!(s.displayNone && s.activityState == 1)"), true)
  val mod = File(dir, "SvelteEngineModule.kt").readText()
  expect("SvelteEngineModule exposes saveStartupChrome", mod.contains("Function(\"saveStartupChrome\")"), true)
  expect("SvelteEngineModule exposes boostMount", mod.contains("Function(\"boostMount\")"), true)
}

fun main(args: Array<String>) {
  roundTripAndBounds()
  wiring(File(args.getOrElse(0) { error("usage: StartupChromeRulesCheck <svelteengine-src-dir>") }))
  println("StartupChromeRulesCheck: $checks checks passed")
}

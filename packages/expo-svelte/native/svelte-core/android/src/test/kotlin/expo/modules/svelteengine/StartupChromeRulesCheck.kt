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
    headerBorderColor = 0xFF26303D.toInt(),
    headerHeightDp = 84,
    headerTitle = "Inbox\nWithNewline",
    tabBg = 0xFF141920.toInt(),
    tabBorderColor = 0xFF26303D.toInt(),
    tabActiveColor = 0xFF2563EB.toInt(),
    tabInactiveColor = 0xFF64748B.toInt(),
    tabCount = 4,
    activeTab = 2,
    tabHeightDp = 64,
    isRtl = true,
    placeholders = listOf(
      StartupChromeRules.Placeholder(StartupChromeRules.ANCHOR_TOP, 16, 12, 320, 64, 12, 0xFF1A222D.toInt()),
      StartupChromeRules.Placeholder(StartupChromeRules.ANCHOR_BOTTOM, 16, 16, 320, 44, 22, 0xFF1A222D.toInt()),
    ),
  )
  val encoded = StartupChromeRules.format(spec)
  val decoded = StartupChromeRules.parse(encoded) ?: error("failed to parse valid encoded manifest")
  expect("bgColor round-trips", decoded.bgColor, spec.bgColor)
  expect("headerBg round-trips", decoded.headerBg, spec.headerBg)
  expect("headerTextColor round-trips", decoded.headerTextColor, spec.headerTextColor)
  expect("headerBorderColor round-trips", decoded.headerBorderColor, spec.headerBorderColor)
  expect("headerHeightDp round-trips", decoded.headerHeightDp, 84)
  expect("headerTitle strips newlines", decoded.headerTitle, "InboxWithNewline")
  expect("tabBorderColor round-trips", decoded.tabBorderColor, spec.tabBorderColor)
  expect("tabActiveColor round-trips", decoded.tabActiveColor, spec.tabActiveColor)
  expect("tabInactiveColor round-trips", decoded.tabInactiveColor, spec.tabInactiveColor)
  expect("tabCount round-trips", decoded.tabCount, 4)
  expect("activeTab round-trips", decoded.activeTab, 2)
  expect("tabHeightDp round-trips", decoded.tabHeightDp, 64)
  expect("isRtl round-trips", decoded.isRtl, true)
  expect("placeholders round-trip", decoded.placeholders, spec.placeholders)
  expect("shouldShow before first mount", StartupChromeRules.shouldShow(decoded, false), true)
  expect("shouldShow after first mount", StartupChromeRules.shouldShow(decoded, true), false)

  // Backward compatibility: legacy v=1 payload with only bg+rtl still parses cleanly.
  val legacy = StartupChromeRules.parse("v=1\nbg=-16777216\nrtl=1") ?: error("legacy payload must still parse")
  expect("legacy bgColor", legacy.bgColor, 0xFF000000.toInt())
  expect("legacy placeholders empty", legacy.placeholders.size, 0)

  // Clamping & fail-closed rejections
  val clamped = StartupChromeRules.parse(StartupChromeRules.format(StartupChromeRules.Spec(bgColor = 0xFF112233.toInt(), headerHeightDp = 999, tabCount = 99, activeTab = 50, headerTitle = "A".repeat(200))))!!
  expect("headerHeight clamped", clamped.headerHeightDp, StartupChromeRules.MAX_BAR_DP)
  expect("tabCount clamped", clamped.tabCount, StartupChromeRules.MAX_TABS)
  expect("activeTab clamped", clamped.activeTab, StartupChromeRules.MAX_TABS - 1)
  expect("title length clamped", clamped.headerTitle.length, StartupChromeRules.MAX_TITLE_CHARS)

  expect("null rejected", StartupChromeRules.parse(null), null)
  expect("empty rejected", StartupChromeRules.parse(""), null)
  expect("oversize rejected", StartupChromeRules.parse("v=1\nbg=-1\nht=" + "x".repeat(5000)), null)
  expect("wrong version rejected", StartupChromeRules.parse("v=99\nbg=-1"), null)
  expect("invisible empty spec rejected", StartupChromeRules.parse("v=1\nbg=0\nhh=0\ntc=0"), null)
  expect("malformed int rejected", StartupChromeRules.parse("v=1\nbg=notanint"), null)
  expect("malformed placeholder rejected fail-closed", StartupChromeRules.parse("v=1\nbg=-1\npr=bad,tuple"), null)
}

private fun wiring(dir: File) {
  val root = File(dir, "views/EngineRoot.kt").readText()
  expect("EngineRoot shows and dismisses startup chrome", root.contains("fun showStartupChrome") && root.contains("fun dismissStartupChrome"), true)
  expect("EngineRoot measures and lays out startupShell instead of leaving it 0x0", root.contains("startupShell?.measure(") && root.contains("startupShell?.layout("), true)
  val mm = File(dir, "MountingManager.kt").readText()
  expect("MountingManager dismisses both EngineRoot and Activity startup chrome on first mount", mm.contains("root.dismissStartupChrome()") && mm.contains("StartupChrome.dismissActivityOverlay()"), true)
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

package expo.modules.svelteengine

import kotlin.system.exitProcess

/**
 * Plain-JVM check of what the status and navigation bars do by default (`SystemBarsRules`): `auto` follows the system appearance (dark icons by day, light
 * icons at night), an explicit style wins, and the window is written the first time even when no option was ever set.
 * Usage: SystemBarsRulesCheck   (src/test/run.sh)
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

fun main() {
  expect("auto by day has dark icons", SystemBarsRules.darkIcons(SystemBarsRules.AUTO, night = false), true)
  expect("auto at night has light icons", SystemBarsRules.darkIcons(SystemBarsRules.AUTO, night = true), false)
  expect("light style has light icons by day", SystemBarsRules.darkIcons(SystemBarsRules.LIGHT, night = false), false)
  expect("light style has light icons at night", SystemBarsRules.darkIcons(SystemBarsRules.LIGHT, night = true), false)
  expect("dark style has dark icons by day", SystemBarsRules.darkIcons(SystemBarsRules.DARK, night = false), true)
  expect("dark style has dark icons at night", SystemBarsRules.darkIcons(SystemBarsRules.DARK, night = true), true)
  expect("an unknown style is auto", SystemBarsRules.darkIcons(9, night = false), true)
  // The window is written the first time even though "no spec" equals the initial "nothing applied": an app that sets no option still gets the default.
  expect("the first write happens even for the same (empty) spec", SystemBarsRules.needsWrite(written = false, sameAsApplied = true), true)
  expect("an unchanged spec is not written again", SystemBarsRules.needsWrite(written = true, sameAsApplied = true), false)
  expect("a changed spec is written", SystemBarsRules.needsWrite(written = true, sameAsApplied = false), true)
  // The system switched between light and night while the app ran: the same spec is written again, so `auto` draws its icons for the new appearance.
  expect("an unchanged spec is written again after a switch to or from night", SystemBarsRules.needsWrite(written = true, sameAsApplied = true, sameNight = false), true)
  expect("an unchanged spec in the same appearance is not", SystemBarsRules.needsWrite(written = true, sameAsApplied = true, sameNight = true), false)

  // Delta-only window writes: pushing/popping a screen that flips only statusStyle ("dark" <-> "light") on the same
  // window must NOT rewrite statusHidden (controller.show(statusBars())) or navigationBarColor (relayoutWindow storm).
  val firstWrite = SystemBarsRules.diffMask(
    sameWindow = false,
    lightStatus = true, prevLightStatus = true,
    lightNav = true, prevLightNav = true,
    statusHidden = false, prevStatusHidden = false,
    navColor = 0, prevNavColor = 0,
  )
  expect("first write on a new window updates all bar attributes", firstWrite, SystemBarsRules.FLAG_ALL)
  val statusStyleOnly = SystemBarsRules.diffMask(
    sameWindow = true,
    lightStatus = false, prevLightStatus = true,
    lightNav = true, prevLightNav = true,
    statusHidden = false, prevStatusHidden = false,
    navColor = 0, prevNavColor = 0,
  )
  expect("statusStyle-only flip sets ONLY FLAG_LIGHT_STATUS (zero redundant show/navColor writes)", statusStyleOnly, SystemBarsRules.FLAG_LIGHT_STATUS)
  val noChange = SystemBarsRules.diffMask(
    sameWindow = true,
    lightStatus = false, prevLightStatus = false,
    lightNav = true, prevLightNav = true,
    statusHidden = false, prevStatusHidden = false,
    navColor = 0, prevNavColor = 0,
  )
  expect("identical effective bar values produce empty diff mask", noChange, 0)
  val hideToggle = SystemBarsRules.diffMask(
    sameWindow = true,
    lightStatus = false, prevLightStatus = false,
    lightNav = true, prevLightNav = true,
    statusHidden = true, prevStatusHidden = false,
    navColor = 0, prevNavColor = 0,
  )
  expect("statusHidden toggle sets FLAG_STATUS_HIDDEN", hideToggle, SystemBarsRules.FLAG_STATUS_HIDDEN)
  // Anti-theatre mutation: unconditional FLAG_ALL on statusStyle-only flip falsely trips FLAG_STATUS_HIDDEN.
  val buggyUnconditionalMask = SystemBarsRules.FLAG_ALL
  expect("mutation: unconditional bar write falsely triggers FLAG_STATUS_HIDDEN on statusStyle-only flip", (buggyUnconditionalMask and SystemBarsRules.FLAG_STATUS_HIDDEN) != 0 && (statusStyleOnly and SystemBarsRules.FLAG_STATUS_HIDDEN) == 0, true)

  // Transition deferral: cold-start first write runs immediately; subsequent bar writes defer during active stack transitions.
  expect("active transition on already-written window defers SystemBars write until settle", SystemBarsRules.shouldDeferForTransition(hasActiveStackTransition = true, hasWrittenWindow = true), true)
  expect("cold-start first write never defers even if transition active", SystemBarsRules.shouldDeferForTransition(hasActiveStackTransition = true, hasWrittenWindow = false), false)
  expect("settled stack applies SystemBars immediately", SystemBarsRules.shouldDeferForTransition(hasActiveStackTransition = false, hasWrittenWindow = true), false)
  val buggyNeverDefer = false
  expect("mutation: never deferring SystemBars triggers relayoutWindow mid-transition on f01", buggyNeverDefer != SystemBarsRules.shouldDeferForTransition(hasActiveStackTransition = true, hasWrittenWindow = true), true)

  System.err.println("SystemBarsRulesCheck: $checks checks, $failures failures")
  if (failures > 0) exitProcess(1)
}

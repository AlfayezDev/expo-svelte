package expo.modules.svelteengine

/**
 * What the status and navigation bars do when an option is not set (`statusBar` / `navigationBar` of `<Screen>`, SPEC.md, "Screen API contract": `auto`
 * follows the system appearance), without Android types so that the host check (`src/test/run.sh`, `SystemBarsRulesCheck`) can run it.
 */
object SystemBarsRules {
  /** The style numbers of record 125: 0 `auto`, 1 `light` (light icons, for a dark background), 2 `dark` (dark icons, for a light background). */
  const val AUTO = 0
  const val LIGHT = 1
  const val DARK = 2

  /**
   * Whether the bar draws dark icons. `auto` follows the system: dark icons in the light appearance, light icons in the night one, which is what the
   * engine's header draws itself in (it follows the same configuration), so the icons are readable on it whatever the app's own colours are.
   * (The platform's flag, `isAppearanceLightStatusBars`, is named for the bar's background: light bar, dark icons.)
   */
  fun darkIcons(style: Int, night: Boolean): Boolean = when (style) {
    LIGHT -> false
    DARK -> true
    else -> !night
  }

  /**
   * Whether the window has to be written for a spec. The first time it always is, even for no spec at all: an app that never sets an option has the
   * default written once, instead of whatever the activity's theme leaves (light icons on a light header, the case that was missed when `applied`
   * began as the spec of "no option" and so equalled it). Afterwards a spec that differs from the one written is, and so is the same spec after the
   * system switched between light and night (`sameNight` false): `auto` draws its icons for the appearance it was written in, and a switch while
   * the app runs does not recreate the activity (React Native's template handles `uiMode` itself), so nothing else would write them again.
   */
  fun needsWrite(written: Boolean, sameAsApplied: Boolean, sameNight: Boolean = true): Boolean = !written || !sameAsApplied || !sameNight

  const val FLAG_LIGHT_STATUS = 1
  const val FLAG_LIGHT_NAV = 2
  const val FLAG_STATUS_HIDDEN = 4
  const val FLAG_NAV_COLOR = 8
  const val FLAG_ALL = FLAG_LIGHT_STATUS or FLAG_LIGHT_NAV or FLAG_STATUS_HIDDEN or FLAG_NAV_COLOR

  /**
   * Bitmask of window system-bar properties that actually changed on [sameWindow].
   * Skipping unchanged `controller.show(statusBars())` and `window.navigationBarColor` writes when only status-bar icon
   * appearance flips prevents spurious `ViewRootImpl.relayoutWindow()` + `dispatchApplyInsets()` + `dispatchOnGlobalLayout()`
   * storms on transition frame `f01`.
   */
  fun diffMask(
    sameWindow: Boolean,
    lightStatus: Boolean,
    prevLightStatus: Boolean,
    lightNav: Boolean,
    prevLightNav: Boolean,
    statusHidden: Boolean,
    prevStatusHidden: Boolean,
    navColor: Int,
    prevNavColor: Int,
  ): Int {
    if (!sameWindow) return FLAG_ALL
    var mask = 0
    if (lightStatus != prevLightStatus) mask = mask or FLAG_LIGHT_STATUS
    if (lightNav != prevLightNav) mask = mask or FLAG_LIGHT_NAV
    if (statusHidden != prevStatusHidden) mask = mask or FLAG_STATUS_HIDDEN
    if (navColor != prevNavColor) mask = mask or FLAG_NAV_COLOR
    return mask
  }

  /**
   * Whether `SystemBars.apply` should defer its window attribute write until active `<Stack>` transitions settle.
   * Cold-start first write (`!hasWrittenWindow`) always runs immediately; subsequent flips during a push/pop wait
   * for settle so `ViewRootImpl.relayoutWindow()` (5+ ms) never stalls frame `f01` while the outgoing screen is still visible.
   */
  fun shouldDeferForTransition(
    hasActiveStackTransition: Boolean,
    hasWrittenWindow: Boolean,
  ): Boolean = hasActiveStackTransition && hasWrittenWindow
}

package expo.modules.svelteengine

import android.content.Context
import android.graphics.Typeface
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import kotlin.math.roundToInt

/**
 * Persists and renders a native first-frame chrome shell (background, header bar, bottom tab bar)
 * before Hermes finishes cold boot. Dismissed atomically on the first non-empty Fabric commit.
 */
object StartupChrome {
  private const val PREFS = "svelte_startup_chrome"
  private const val KEY = "manifest"

  fun save(context: Context, encoded: String?) {
    val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (encoded.isNullOrEmpty()) {
      prefs.edit().remove(KEY).apply()
      return
    }
    val parsed = StartupChromeRules.parse(encoded) ?: return
    prefs.edit().putString(KEY, StartupChromeRules.format(parsed)).apply()
  }

  fun load(context: Context): StartupChromeRules.Spec? {
    val raw = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
    return StartupChromeRules.parse(raw)
  }

  /** Builds a zero-touch, accessibility-hidden native shell view matching the last settled chrome. */
  fun buildShellView(context: Context, spec: StartupChromeRules.Spec): View {
    val density = context.resources.displayMetrics.density
    val dp = { v: Int -> (v * density).roundToInt() }
    val shell = FrameLayout(context).apply {
      layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      if ((spec.bgColor ushr 24) != 0) setBackgroundColor(spec.bgColor)
      isClickable = false
      isFocusable = false
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      layoutDirection = if (spec.isRtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
    }

    if (spec.headerHeightDp > 0) {
      val header = FrameLayout(context).apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(spec.headerHeightDp), Gravity.TOP)
        if ((spec.headerBg ushr 24) != 0) setBackgroundColor(spec.headerBg)
        setPaddingRelative(dp(16), dp(8), dp(16), dp(8))
      }
      if (spec.headerTitle.isNotEmpty()) {
        val title = TextView(context).apply {
          text = spec.headerTitle
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
          typeface = Typeface.DEFAULT_BOLD
          if ((spec.headerTextColor ushr 24) != 0) setTextColor(spec.headerTextColor)
          layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START)
        }
        header.addView(title)
      }
      shell.addView(header)
    }

    if (spec.tabCount > 0 && spec.tabHeightDp > 0) {
      val bar = View(context).apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(spec.tabHeightDp), Gravity.BOTTOM)
        if ((spec.tabBg ushr 24) != 0) setBackgroundColor(spec.tabBg)
      }
      shell.addView(bar)
    }

    return shell
  }
}

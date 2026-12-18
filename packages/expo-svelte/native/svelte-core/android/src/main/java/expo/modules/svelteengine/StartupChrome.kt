package expo.modules.svelteengine

import android.app.Activity
import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.lang.ref.WeakReference
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Persists and renders a declarative native frame-0 chrome shell (background, safe-area-aware header bar,
 * bottom tab bar with active pill indicator, and rounded placeholder blocks) directly inside
 * `MainActivity.onCreate` before Hermes initializes. Dismissed atomically on the first Fabric commit
 * with a bounded 3 s fail-safe auto-dismiss so an error during JS boot never strands the overlay.
 */
object StartupChrome {
  private const val PREFS = "svelte_startup_chrome"
  private const val KEY = "manifest"
  private const val FAILSAFE_MS = 3000L

  private val mainHandler = Handler(Looper.getMainLooper())
  private var overlayRef: WeakReference<View>? = null
  private val failsafeDismiss = Runnable { dismissActivityOverlay() }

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

  fun isOverlayShowing(): Boolean = overlayRef?.get() != null

  /**
   * Attaches the persisted frame-0 startup shell onto `activity`'s `android.R.id.content` container
   * right inside `MainActivity.onCreate` before Hermes boots. Safe to call repeatedly.
   */
  @JvmStatic
  fun attachToActivity(activity: Activity) {
    if (overlayRef?.get() != null) return
    val spec = load(activity) ?: return
    val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return
    val shell = buildShellView(activity, spec)
    overlayRef = WeakReference(shell)
    content.addView(shell, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    mainHandler.removeCallbacks(failsafeDismiss)
    mainHandler.postDelayed(failsafeDismiss, FAILSAFE_MS)
  }

  /** Dismisses any active frame-0 Activity overlay atomically on the first Fabric mount commit. */
  @JvmStatic
  fun dismissActivityOverlay() {
    mainHandler.removeCallbacks(failsafeDismiss)
    val view = overlayRef?.get()
    overlayRef = null
    if (view == null) return
    val remove = Runnable { (view.parent as? ViewGroup)?.removeView(view) }
    if (Looper.myLooper() == Looper.getMainLooper()) remove.run() else mainHandler.post(remove)
  }

  /** Builds a zero-touch, accessibility-hidden, safe-area-aware native shell view matching the last settled chrome. */
  fun buildShellView(context: Context, spec: StartupChromeRules.Spec): View {
    val density = context.resources.displayMetrics.density
    val dp = { v: Int -> (v * density).roundToInt() }
    val hairlinePx = max(1, (0.5f * density).roundToInt())

    val shell = FrameLayout(context).apply {
      layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      if ((spec.bgColor ushr 24) != 0) setBackgroundColor(spec.bgColor)
      isClickable = false
      isFocusable = false
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      layoutDirection = if (spec.isRtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
    }

    var headerView: FrameLayout? = null
    if (spec.headerHeightDp > 0) {
      val header = FrameLayout(context).apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(spec.headerHeightDp), Gravity.TOP)
        if ((spec.headerBg ushr 24) != 0) setBackgroundColor(spec.headerBg)
      }
      if (spec.headerTitle.isNotEmpty()) {
        val title = TextView(context).apply {
          text = spec.headerTitle
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
          typeface = Typeface.DEFAULT_BOLD
          if ((spec.headerTextColor ushr 24) != 0) setTextColor(spec.headerTextColor)
          layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply {
            marginStart = dp(16)
            marginEnd = dp(16)
            bottomMargin = dp(10)
          }
        }
        header.addView(title)
      }
      if ((spec.headerBorderColor ushr 24) != 0) {
        val divider = View(context).apply {
          setBackgroundColor(spec.headerBorderColor)
          layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, hairlinePx, Gravity.BOTTOM)
        }
        header.addView(divider)
      }
      shell.addView(header)
      headerView = header
    }

    var tabContainer: FrameLayout? = null
    if (spec.tabCount > 0 && spec.tabHeightDp > 0) {
      val tabs = FrameLayout(context).apply {
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(spec.tabHeightDp), Gravity.BOTTOM)
        if ((spec.tabBg ushr 24) != 0) setBackgroundColor(spec.tabBg)
      }
      if ((spec.tabBorderColor ushr 24) != 0) {
        val divider = View(context).apply {
          setBackgroundColor(spec.tabBorderColor)
          layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, hairlinePx, Gravity.TOP)
        }
        tabs.addView(divider)
      }
      val row = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        layoutDirection = if (spec.isRtl) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR
        layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(spec.tabHeightDp), Gravity.TOP)
      }
      val activeColor = if ((spec.tabActiveColor ushr 24) != 0) spec.tabActiveColor else 0x55FFFFFF
      val inactiveColor = if ((spec.tabInactiveColor ushr 24) != 0) spec.tabInactiveColor else 0x22888888
      for (i in 0 until spec.tabCount) {
        val slot = FrameLayout(context).apply {
          layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
        }
        val active = i == spec.activeTab
        val pill = View(context).apply {
          val w = dp(if (active) 40 else 24)
          val h = dp(if (active) 24 else 20)
          layoutParams = FrameLayout.LayoutParams(w, h, Gravity.CENTER)
          background = GradientDrawable().apply {
            setColor(if (active) activeColor else inactiveColor)
            cornerRadius = dp(12).toFloat()
          }
        }
        slot.addView(pill)
        row.addView(slot)
      }
      tabs.addView(row)
      shell.addView(tabs)
      tabContainer = tabs
    }

    val topRects = ArrayList<Pair<View, StartupChromeRules.Placeholder>>()
    val bottomRects = ArrayList<Pair<View, StartupChromeRules.Placeholder>>()
    for (p in spec.placeholders) {
      val block = View(context).apply {
        background = GradientDrawable().apply {
          setColor(p.color)
          if (p.radiusDp > 0) cornerRadius = dp(p.radiusDp).toFloat()
        }
        val gravity = (if (p.anchor == StartupChromeRules.ANCHOR_BOTTOM) Gravity.BOTTOM else Gravity.TOP) or Gravity.START
        val lp = FrameLayout.LayoutParams(dp(p.widthDp), dp(p.heightDp), gravity).apply {
          marginStart = dp(p.xDp)
          if (p.anchor == StartupChromeRules.ANCHOR_BOTTOM) {
            bottomMargin = dp(spec.tabHeightDp + p.yDp)
          } else {
            topMargin = dp(spec.headerHeightDp + p.yDp)
          }
        }
        layoutParams = lp
      }
      shell.addView(block)
      if (p.anchor == StartupChromeRules.ANCHOR_BOTTOM) bottomRects.add(block to p) else topRects.add(block to p)
    }

    // Apply system bar safe-area insets dynamically as soon as attached to the Activity window.
    shell.setOnApplyWindowInsetsListener { _, insets ->
      val topInset: Int
      val bottomInset: Int
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val bars = insets.getInsets(WindowInsets.Type.systemBars())
        topInset = bars.top
        bottomInset = bars.bottom
      } else {
        @Suppress("DEPRECATION")
        topInset = insets.systemWindowInsetTop
        @Suppress("DEPRECATION")
        bottomInset = insets.systemWindowInsetBottom
      }
      headerView?.let { h ->
        val lp = h.layoutParams as FrameLayout.LayoutParams
        lp.height = topInset + dp(spec.headerHeightDp)
        h.layoutParams = lp
      }
      tabContainer?.let { t ->
        val lp = t.layoutParams as FrameLayout.LayoutParams
        lp.height = bottomInset + dp(spec.tabHeightDp)
        t.layoutParams = lp
        t.setPadding(0, 0, 0, bottomInset)
      }
      for ((v, p) in topRects) {
        val lp = v.layoutParams as FrameLayout.LayoutParams
        lp.topMargin = topInset + dp(spec.headerHeightDp + p.yDp)
        v.layoutParams = lp
      }
      for ((v, p) in bottomRects) {
        val lp = v.layoutParams as FrameLayout.LayoutParams
        lp.bottomMargin = bottomInset + dp(spec.tabHeightDp + p.yDp)
        v.layoutParams = lp
      }
      insets
    }

    return shell
  }
}

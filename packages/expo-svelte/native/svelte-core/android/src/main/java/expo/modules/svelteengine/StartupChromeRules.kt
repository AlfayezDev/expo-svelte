package expo.modules.svelteengine

/**
 * Pure, deterministic parser/serializer for the native startup chrome shell (`StartupChrome.kt`, #173).
 * Zero Android/org.json dependencies so `StartupChromeRulesCheck` runs on the host JVM.
 *
 * Wire format: newline-delimited `key=value` lines (bounded to [MAX_PAYLOAD_CHARS], backward-compatible `v=1`):
 *   v=1
 *   bg=-16777216
 *   hbg=-15790321
 *   hfg=-1
 *   hb=-14540254           (optional header bottom hairline ARGB)
 *   hh=56
 *   ht=Inbox
 *   tbg=-15790321
 *   tb=-14540254           (optional tab bar top hairline ARGB)
 *   tac=-14245889          (optional active tab indicator ARGB)
 *   tic=-10066330          (optional inactive tab indicator ARGB)
 *   tc=4
 *   ta=0
 *   th=64
 *   rtl=1
 *   pr=0,16,12,320,64,12,-15132391   (optional repeated placeholder rect: anchor,x,y,w,h,r,argb; max 16)
 */
object StartupChromeRules {
  const val MANIFEST_VERSION = 1
  const val MAX_PAYLOAD_CHARS = 4096
  const val MAX_LINES = 64
  const val MAX_TITLE_CHARS = 80
  const val MAX_TABS = 8
  const val MAX_BAR_DP = 160
  const val MAX_PLACEHOLDERS = 16
  const val MAX_COORD_DP = 2000
  const val MAX_RADIUS_DP = 100
  const val ANCHOR_TOP = 0
  const val ANCHOR_BOTTOM = 1

  data class Placeholder(
    val anchor: Int = ANCHOR_TOP,
    val xDp: Int = 0,
    val yDp: Int = 0,
    val widthDp: Int = 0,
    val heightDp: Int = 0,
    val radiusDp: Int = 0,
    val color: Int = 0,
  )

  data class Spec(
    val version: Int = MANIFEST_VERSION,
    val bgColor: Int = 0,
    val headerBg: Int = 0,
    val headerTextColor: Int = 0,
    val headerBorderColor: Int = 0,
    val headerHeightDp: Int = 0,
    val headerTitle: String = "",
    val tabBg: Int = 0,
    val tabBorderColor: Int = 0,
    val tabActiveColor: Int = 0,
    val tabInactiveColor: Int = 0,
    val tabCount: Int = 0,
    val activeTab: Int = 0,
    val tabHeightDp: Int = 0,
    val isRtl: Boolean = false,
    val placeholders: List<Placeholder> = emptyList(),
  )

  fun sanitizeTitle(raw: String): String {
    if (raw.isEmpty()) return ""
    val sb = StringBuilder(minOf(raw.length, MAX_TITLE_CHARS))
    for (i in 0 until raw.length) {
      if (sb.length >= MAX_TITLE_CHARS) break
      val c = raw[i]
      if (c == '\n' || c == '\r' || c == '\u0000') continue
      sb.append(c)
    }
    return sb.toString()
  }

  /** Parses one `anchor,x,y,w,h,r,argb` placeholder tuple fail-closed; returns null if malformed or invisible. */
  fun parsePlaceholder(raw: String): Placeholder? {
    val parts = raw.split(',')
    if (parts.size != 7) return null
    val anchor = parts[0].toIntOrNull() ?: return null
    if (anchor != ANCHOR_TOP && anchor != ANCHOR_BOTTOM) return null
    val x = (parts[1].toIntOrNull() ?: return null).coerceIn(0, MAX_COORD_DP)
    val y = (parts[2].toIntOrNull() ?: return null).coerceIn(0, MAX_COORD_DP)
    val w = (parts[3].toIntOrNull() ?: return null).coerceIn(0, MAX_COORD_DP)
    val h = (parts[4].toIntOrNull() ?: return null).coerceIn(0, MAX_COORD_DP)
    val r = (parts[5].toIntOrNull() ?: return null).coerceIn(0, MAX_RADIUS_DP)
    val color = parts[6].toIntOrNull() ?: return null
    if (w <= 0 || h <= 0 || (color ushr 24) == 0) return null
    return Placeholder(anchor, x, y, w, h, r, color)
  }

  /** Serializes [spec] into a compact bounded `key=value` payload. */
  fun format(spec: Spec): String {
    val title = sanitizeTitle(spec.headerTitle)
    val hh = spec.headerHeightDp.coerceIn(0, MAX_BAR_DP)
    val tc = spec.tabCount.coerceIn(0, MAX_TABS)
    val ta = if (tc > 0) spec.activeTab.coerceIn(0, tc - 1) else 0
    val th = spec.tabHeightDp.coerceIn(0, MAX_BAR_DP)
    return buildString(256) {
      append("v=").append(MANIFEST_VERSION).append('\n')
      append("bg=").append(spec.bgColor).append('\n')
      append("hbg=").append(spec.headerBg).append('\n')
      append("hfg=").append(spec.headerTextColor).append('\n')
      if (spec.headerBorderColor != 0) append("hb=").append(spec.headerBorderColor).append('\n')
      append("hh=").append(hh).append('\n')
      if (title.isNotEmpty()) append("ht=").append(title).append('\n')
      append("tbg=").append(spec.tabBg).append('\n')
      if (spec.tabBorderColor != 0) append("tb=").append(spec.tabBorderColor).append('\n')
      if (spec.tabActiveColor != 0) append("tac=").append(spec.tabActiveColor).append('\n')
      if (spec.tabInactiveColor != 0) append("tic=").append(spec.tabInactiveColor).append('\n')
      append("tc=").append(tc).append('\n')
      append("ta=").append(ta).append('\n')
      append("th=").append(th).append('\n')
      append("rtl=").append(if (spec.isRtl) 1 else 0)
      var emitted = 0
      for (p in spec.placeholders) {
        if (emitted >= MAX_PLACEHOLDERS) break
        val w = p.widthDp.coerceIn(0, MAX_COORD_DP)
        val h = p.heightDp.coerceIn(0, MAX_COORD_DP)
        if (w <= 0 || h <= 0 || (p.color ushr 24) == 0) continue
        val a = if (p.anchor == ANCHOR_BOTTOM) ANCHOR_BOTTOM else ANCHOR_TOP
        val x = p.xDp.coerceIn(0, MAX_COORD_DP)
        val y = p.yDp.coerceIn(0, MAX_COORD_DP)
        val r = p.radiusDp.coerceIn(0, MAX_RADIUS_DP)
        append("\npr=").append(a).append(',').append(x).append(',').append(y)
          .append(',').append(w).append(',').append(h).append(',').append(r).append(',').append(p.color)
        emitted++
      }
    }
  }

  /** Parses a persisted manifest fail-closed; returns null on empty, oversized, wrong-version, or malformed input. */
  fun parse(raw: String?): Spec? {
    if (raw == null || raw.isEmpty() || raw.length > MAX_PAYLOAD_CHARS) return null
    var version = -1
    var bgColor = 0
    var headerBg = 0
    var headerTextColor = 0
    var headerBorderColor = 0
    var headerHeightDp = 0
    var headerTitle = ""
    var tabBg = 0
    var tabBorderColor = 0
    var tabActiveColor = 0
    var tabInactiveColor = 0
    var tabCount = 0
    var activeTab = 0
    var tabHeightDp = 0
    var isRtl = false
    val placeholders = ArrayList<Placeholder>(4)

    var start = 0
    var lines = 0
    while (start <= raw.length && lines < MAX_LINES) {
      val nl = raw.indexOf('\n', start)
      val end = if (nl < 0) raw.length else nl
      if (end > start) {
        val eq = raw.indexOf('=', start)
        if (eq > start && eq < end) {
          val k = raw.substring(start, eq)
          val v = raw.substring(eq + 1, end)
          when (k) {
            "v" -> version = v.toIntOrNull() ?: return null
            "bg" -> bgColor = v.toIntOrNull() ?: return null
            "hbg" -> headerBg = v.toIntOrNull() ?: return null
            "hfg" -> headerTextColor = v.toIntOrNull() ?: return null
            "hb" -> headerBorderColor = v.toIntOrNull() ?: return null
            "hh" -> headerHeightDp = (v.toIntOrNull() ?: return null).coerceIn(0, MAX_BAR_DP)
            "ht" -> headerTitle = sanitizeTitle(v)
            "tbg" -> tabBg = v.toIntOrNull() ?: return null
            "tb" -> tabBorderColor = v.toIntOrNull() ?: return null
            "tac" -> tabActiveColor = v.toIntOrNull() ?: return null
            "tic" -> tabInactiveColor = v.toIntOrNull() ?: return null
            "tc" -> tabCount = (v.toIntOrNull() ?: return null).coerceIn(0, MAX_TABS)
            "ta" -> activeTab = v.toIntOrNull() ?: return null
            "th" -> tabHeightDp = (v.toIntOrNull() ?: return null).coerceIn(0, MAX_BAR_DP)
            "rtl" -> isRtl = v == "1"
            "pr" -> {
              if (placeholders.size < MAX_PLACEHOLDERS) {
                val p = parsePlaceholder(v) ?: return null
                placeholders.add(p)
              }
            }
          }
        }
      }
      lines++
      if (nl < 0) break
      start = nl + 1
    }
    if (version != MANIFEST_VERSION) return null
    if ((bgColor ushr 24) == 0 && headerHeightDp == 0 && tabCount == 0 && placeholders.isEmpty()) return null
    val clampedActive = if (tabCount > 0) activeTab.coerceIn(0, tabCount - 1) else 0
    return Spec(
      version = version,
      bgColor = bgColor,
      headerBg = headerBg,
      headerTextColor = headerTextColor,
      headerBorderColor = headerBorderColor,
      headerHeightDp = headerHeightDp,
      headerTitle = headerTitle,
      tabBg = tabBg,
      tabBorderColor = tabBorderColor,
      tabActiveColor = tabActiveColor,
      tabInactiveColor = tabInactiveColor,
      tabCount = tabCount,
      activeTab = clampedActive,
      tabHeightDp = tabHeightDp,
      isRtl = isRtl,
      placeholders = placeholders,
    )
  }

  /** Whether the native first-frame shell should render while Hermes boots. */
  fun shouldShow(spec: Spec?, firstMountApplied: Boolean): Boolean =
    !firstMountApplied && spec != null && spec.version == MANIFEST_VERSION
}

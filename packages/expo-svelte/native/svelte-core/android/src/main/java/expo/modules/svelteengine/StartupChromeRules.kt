package expo.modules.svelteengine

/**
 * Pure, deterministic parser/serializer for the native startup chrome shell (`StartupChrome.kt`).
 * Zero Android/org.json dependencies so `StartupChromeRulesCheck` runs on the host JVM.
 *
 * Wire format: newline-delimited `key=value` lines (bounded to [MAX_PAYLOAD_CHARS]):
 *   v=1
 *   bg=-16777216
 *   hbg=-15790321
 *   hfg=-1
 *   hh=56
 *   ht=Inbox
 *   tbg=-15790321
 *   tc=4
 *   ta=0
 *   th=64
 *   rtl=1
 */
object StartupChromeRules {
  const val MANIFEST_VERSION = 1
  const val MAX_PAYLOAD_CHARS = 2048
  const val MAX_TITLE_CHARS = 80
  const val MAX_TABS = 8
  const val MAX_BAR_DP = 160

  data class Spec(
    val version: Int = MANIFEST_VERSION,
    val bgColor: Int = 0,
    val headerBg: Int = 0,
    val headerTextColor: Int = 0,
    val headerHeightDp: Int = 0,
    val headerTitle: String = "",
    val tabBg: Int = 0,
    val tabCount: Int = 0,
    val activeTab: Int = 0,
    val tabHeightDp: Int = 0,
    val isRtl: Boolean = false,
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

  /** Serializes [spec] into a compact bounded `key=value` payload. */
  fun format(spec: Spec): String {
    val title = sanitizeTitle(spec.headerTitle)
    val hh = spec.headerHeightDp.coerceIn(0, MAX_BAR_DP)
    val tc = spec.tabCount.coerceIn(0, MAX_TABS)
    val ta = if (tc > 0) spec.activeTab.coerceIn(0, tc - 1) else 0
    val th = spec.tabHeightDp.coerceIn(0, MAX_BAR_DP)
    return buildString(160) {
      append("v=").append(MANIFEST_VERSION).append('\n')
      append("bg=").append(spec.bgColor).append('\n')
      append("hbg=").append(spec.headerBg).append('\n')
      append("hfg=").append(spec.headerTextColor).append('\n')
      append("hh=").append(hh).append('\n')
      if (title.isNotEmpty()) append("ht=").append(title).append('\n')
      append("tbg=").append(spec.tabBg).append('\n')
      append("tc=").append(tc).append('\n')
      append("ta=").append(ta).append('\n')
      append("th=").append(th).append('\n')
      append("rtl=").append(if (spec.isRtl) 1 else 0)
    }
  }

  /** Parses a persisted manifest fail-closed; returns null on empty, oversized, wrong-version, or malformed input. */
  fun parse(raw: String?): Spec? {
    if (raw == null || raw.isEmpty() || raw.length > MAX_PAYLOAD_CHARS) return null
    var version = -1
    var bgColor = 0
    var headerBg = 0
    var headerTextColor = 0
    var headerHeightDp = 0
    var headerTitle = ""
    var tabBg = 0
    var tabCount = 0
    var activeTab = 0
    var tabHeightDp = 0
    var isRtl = false

    var start = 0
    var lines = 0
    while (start <= raw.length && lines < 32) {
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
            "hh" -> headerHeightDp = (v.toIntOrNull() ?: return null).coerceIn(0, MAX_BAR_DP)
            "ht" -> headerTitle = sanitizeTitle(v)
            "tbg" -> tabBg = v.toIntOrNull() ?: return null
            "tc" -> tabCount = (v.toIntOrNull() ?: return null).coerceIn(0, MAX_TABS)
            "ta" -> activeTab = v.toIntOrNull() ?: return null
            "th" -> tabHeightDp = (v.toIntOrNull() ?: return null).coerceIn(0, MAX_BAR_DP)
            "rtl" -> isRtl = v == "1"
          }
        }
      }
      lines++
      if (nl < 0) break
      start = nl + 1
    }
    if (version != MANIFEST_VERSION) return null
    if ((bgColor ushr 24) == 0 && headerHeightDp == 0 && tabCount == 0) return null
    val clampedActive = if (tabCount > 0) activeTab.coerceIn(0, tabCount - 1) else 0
    return Spec(
      version = version,
      bgColor = bgColor,
      headerBg = headerBg,
      headerTextColor = headerTextColor,
      headerHeightDp = headerHeightDp,
      headerTitle = headerTitle,
      tabBg = tabBg,
      tabCount = tabCount,
      activeTab = clampedActive,
      tabHeightDp = tabHeightDp,
      isRtl = isRtl,
    )
  }

  /** Whether the native first-frame shell should render while Hermes boots. */
  fun shouldShow(spec: Spec?, firstMountApplied: Boolean): Boolean =
    !firstMountApplied && spec != null && spec.version == MANIFEST_VERSION
}

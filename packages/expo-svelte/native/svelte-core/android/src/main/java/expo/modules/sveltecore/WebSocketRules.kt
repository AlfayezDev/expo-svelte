package expo.modules.sveltecore

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Pure-Kotlin WebSocket protocol, URL, and close-frame validation rules.
 * Kept free of Android/Expo imports so JVM host checks (`src/test/websocket.sh`) exercise the exact production logic.
 */
internal object WebSocketRules {
  const val DEFAULT_MAX_MESSAGE_SIZE: Int = 16 * 1024 * 1024
  const val CLOSE_NORMAL: Int = 1000
  const val CLOSE_ABNORMAL: Int = 1006
  const val CLOSE_MESSAGE_TOO_BIG: Int = 1009
  const val MAX_CLOSE_REASON_BYTES: Int = 123

  /**
   * Normalizes a `ws://` / `wss://` URL into the corresponding HTTP upgrade `HttpUrl`,
   * rejecting fragments (`#...`) and non-WebSocket schemes.
   */
  fun parseUpgradeUrl(rawUrl: String): HttpUrl? {
    if (rawUrl.contains('#')) return null
    val lower = rawUrl.lowercase()
    val httpSchemeUrl = when {
      lower.startsWith("ws://") -> "http://" + rawUrl.substring(5)
      lower.startsWith("wss://") -> "https://" + rawUrl.substring(6)
      else -> return null
    }
    return httpSchemeUrl.toHttpUrlOrNull()
  }

  /** RFC 6455 / WHATWG client-allowed close status code: `1000` or `3000..4999`. */
  fun isValidClientCloseCode(code: Int): Boolean =
    code == CLOSE_NORMAL || (code in 3000..4999)

  /** RFC 6455 §5.5: close reason UTF-8 byte length must not exceed 123 bytes. */
  fun isValidCloseReason(reason: String): Boolean =
    reason.toByteArray(Charsets.UTF_8).size <= MAX_CLOSE_REASON_BYTES

  /** Returns `DEFAULT_MAX_MESSAGE_SIZE` when `requested <= 0`. */
  fun clampMaxMessageSize(requested: Int): Int =
    if (requested > 0) requested else DEFAULT_MAX_MESSAGE_SIZE

  /** Extracts negotiated `Sec-WebSocket-Protocol` matching one of the requested subprotocols (or `""`). */
  fun negotiatedProtocol(requested: List<String>, responseHeader: String?): String {
    val selected = responseHeader?.trim().orEmpty()
    if (selected.isEmpty()) return ""
    if (requested.isEmpty()) return selected
    return requested.firstOrNull { it.equals(selected, ignoreCase = true) } ?: selected
  }
}

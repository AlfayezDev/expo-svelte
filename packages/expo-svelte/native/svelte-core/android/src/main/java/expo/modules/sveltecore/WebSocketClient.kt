package expo.modules.sveltecore

import okhttp3.Headers
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

internal data class WebSocketConnectSpec(
  val url: String,
  val headers: List<Pair<String, String>> = emptyList(),
  val protocols: List<String> = emptyList(),
  val maxMessageSize: Int = WebSocketRules.DEFAULT_MAX_MESSAGE_SIZE
)

internal interface WebSocketCallbacks {
  fun onOpen(id: Int, protocol: String, extensions: String)
  fun onText(id: Int, text: String)
  fun onBinary(id: Int, bytes: ByteArray)
  fun onError(id: Int, message: String)
  fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean)
}

/**
 * Pure-Kotlin OkHttp WebSocket manager behind `SvelteWebSocketModule` (`#167`).
 *
 * Delivers incoming binary frames directly as `ByteArray` (zero Base64), sends outgoing binary frames as `ByteString`,
 * explicitly disables HTTP redirect following (`followRedirects(false)` & `followSslRedirects(false)`) so upgrade
 * `Authorization`/`Cookie` headers can never be forwarded across redirects, enforces `maxMessageSize`, and tears down
 * cleanly on `close`, `abort`, GC release, or module `OnDestroy`.
 */
internal class WebSocketManager(
  private val baseClient: () -> OkHttpClient,
  private val callbacks: WebSocketCallbacks
) {
  private val sockets = ConcurrentHashMap<Int, ManagedSocket>()

  fun create(id: Int): ManagedSocket {
    val managed = ManagedSocket(id, this)
    sockets[id] = managed
    return managed
  }

  internal fun deriveClient(): OkHttpClient =
    baseClient()
      .newBuilder()
      .followRedirects(false)
      .followSslRedirects(false)
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .build()

  internal fun emitOpen(id: Int, protocol: String, extensions: String) = callbacks.onOpen(id, protocol, extensions)
  internal fun emitText(id: Int, text: String) = callbacks.onText(id, text)
  internal fun emitBinary(id: Int, bytes: ByteArray) = callbacks.onBinary(id, bytes)
  internal fun emitError(id: Int, message: String) = callbacks.onError(id, message)
  internal fun emitClose(id: Int, code: Int, reason: String, wasClean: Boolean) {
    sockets.remove(id)
    callbacks.onClose(id, code, reason, wasClean)
  }

  fun shutdownAll() {
    val snapshot = sockets.values.toList()
    sockets.clear()
    for (socket in snapshot) socket.release()
  }
}

internal class ManagedSocket(
  val id: Int,
  private val manager: WebSocketManager
) {
  private val lock = Any()
  private var ws: WebSocket? = null
  private var closed = false
  private var started = false
  private var maxMessageSize = WebSocketRules.DEFAULT_MAX_MESSAGE_SIZE

  fun connect(spec: WebSocketConnectSpec) {
    val httpUrl = WebSocketRules.parseUpgradeUrl(spec.url)
    if (httpUrl == null) {
      failAndClose("Invalid WebSocket URL: ${spec.url}")
      return
    }
    synchronized(lock) {
      if (closed || started) return
      started = true
      maxMessageSize = WebSocketRules.clampMaxMessageSize(spec.maxMessageSize)
    }

    val headersBuilder = Headers.Builder()
    var hasProtocolHeader = false
    for ((name, value) in spec.headers) {
      if (value.any { it == '\u0000' || it == '\r' || it == '\n' }) {
        failAndClose("Invalid header value for $name")
        return
      }
      if (name.equals("Sec-WebSocket-Protocol", ignoreCase = true)) hasProtocolHeader = true
      headersBuilder.addUnsafeNonAscii(name, value)
    }
    if (!hasProtocolHeader && spec.protocols.isNotEmpty()) {
      headersBuilder.add("Sec-WebSocket-Protocol", spec.protocols.joinToString(", "))
    }

    val request = try {
      Request.Builder().url(httpUrl).headers(headersBuilder.build()).build()
    } catch (e: IllegalArgumentException) {
      failAndClose("Invalid WebSocket request: ${e.message}")
      return
    }

    val client = manager.deriveClient()
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        val alive = synchronized(lock) { !closed }
        if (!alive) {
          webSocket.cancel()
          return
        }
        val protocol = WebSocketRules.negotiatedProtocol(spec.protocols, response.header("Sec-WebSocket-Protocol"))
        val extensions = response.header("Sec-WebSocket-Extensions").orEmpty()
        manager.emitOpen(id, protocol, extensions)
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        val limit = synchronized(lock) {
          if (closed) return
          maxMessageSize
        }
        if (text.toByteArray(Charsets.UTF_8).size > limit) {
          webSocket.close(WebSocketRules.CLOSE_MESSAGE_TOO_BIG, "Message exceeds maxMessageSize")
          return
        }
        manager.emitText(id, text)
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        val limit = synchronized(lock) {
          if (closed) return
          maxMessageSize
        }
        if (bytes.size > limit) {
          webSocket.close(WebSocketRules.CLOSE_MESSAGE_TOO_BIG, "Message exceeds maxMessageSize")
          return
        }
        // Zero Base64: deliver raw bytes directly across JSI as a Uint8Array.
        manager.emitBinary(id, bytes.toByteArray())
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(code, reason)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        val shouldEmit = synchronized(lock) {
          if (closed) false else {
            closed = true
            ws = null
            true
          }
        }
        if (shouldEmit) manager.emitClose(id, code, reason, true)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        val shouldEmit = synchronized(lock) {
          if (closed) false else {
            closed = true
            ws = null
            true
          }
        }
        if (!shouldEmit) return
        val status = response?.code
        val msg = if (status != null && status in 300..399) {
          "HTTP $status redirect refused on WebSocket upgrade"
        } else {
          t.message ?: t.javaClass.simpleName
        }
        manager.emitError(id, msg)
        manager.emitClose(id, WebSocketRules.CLOSE_ABNORMAL, msg, false)
      }
    }

    val created = client.newWebSocket(request, listener)
    synchronized(lock) {
      if (closed) {
        created.cancel()
      } else {
        ws = created
      }
    }
  }

  fun sendText(text: String): Int {
    val active = synchronized(lock) { if (closed) null else ws } ?: return -1
    val byteLen = text.toByteArray(Charsets.UTF_8).size
    return if (active.send(text)) byteLen else -1
  }

  fun sendBinary(bytes: ByteArray): Int {
    val active = synchronized(lock) { if (closed) null else ws } ?: return -1
    return if (active.send(bytes.toByteString(0, bytes.size))) bytes.size else -1
  }

  fun close(code: Int, reason: String) {
    val active = synchronized(lock) { ws }
    val safeCode = if (WebSocketRules.isValidClientCloseCode(code)) code else WebSocketRules.CLOSE_NORMAL
    val safeReason = if (WebSocketRules.isValidCloseReason(reason)) reason else ""
    if (active != null) {
      active.close(safeCode, safeReason)
    } else {
      abort()
    }
  }

  fun abort() {
    val pair = synchronized(lock) {
      val prev = ws
      val emit = !closed
      closed = true
      ws = null
      prev to emit
    }
    pair.first?.cancel()
    if (pair.second) manager.emitClose(id, WebSocketRules.CLOSE_ABNORMAL, "", false)
  }

  /** Silent teardown on GC release or module shutdown (never emits events into a dead runtime). */
  fun release() {
    val prev = synchronized(lock) {
      val active = ws
      closed = true
      ws = null
      active
    }
    prev?.cancel()
  }

  private fun failAndClose(message: String) {
    val shouldEmit = synchronized(lock) {
      if (closed) false else {
        closed = true
        ws = null
        true
      }
    }
    if (!shouldEmit) return
    manager.emitError(id, message)
    manager.emitClose(id, WebSocketRules.CLOSE_ABNORMAL, message, false)
  }
}

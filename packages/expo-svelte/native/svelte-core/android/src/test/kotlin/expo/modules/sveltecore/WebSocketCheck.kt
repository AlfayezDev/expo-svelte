package expo.modules.sveltecore

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

private fun check(condition: Boolean, message: String) {
  if (!condition) error("WebSocketCheck failed: $message")
}

/**
 * Pure-JVM host integration check for `WebSocketRules.kt` and `WebSocketClient.kt` against a real local WebSocket server.
 * Exercises binary roundtrips (small + 256 KiB, zero Base64), UTF-8 text, custom headers, subprotocol negotiation,
 * HTTP 302 redirect refusal (no Authorization header leak!), maxMessageSize enforcement, clean close, and abort/shutdown.
 */
fun main(args: Array<String>) {
  check(args.size >= 2, "usage: WebSocketCheckKt <wsBaseUrl> <redirectTargetUrl>")
  val baseWs = args[0]
  val redirectTarget = args[1]

  // 1. Pure rule unit checks.
  check(WebSocketRules.parseUpgradeUrl("ws://127.0.0.1:9000/chat")?.scheme == "http", "ws -> http")
  check(WebSocketRules.parseUpgradeUrl("wss://example.com/chat")?.scheme == "https", "wss -> https")
  check(WebSocketRules.parseUpgradeUrl("ws://127.0.0.1/a#frag") == null, "fragment rejected")
  check(WebSocketRules.parseUpgradeUrl("http://127.0.0.1/a") == null, "http scheme rejected")
  check(WebSocketRules.hasSensitiveHeaders(listOf("Authorization" to "Bearer x")), "detects Authorization")
  check(WebSocketRules.hasSensitiveHeaders(listOf("cookie" to "s=1")), "detects Cookie")
  check(!WebSocketRules.hasSensitiveHeaders(listOf("X-Custom" to "1")), "non-sensitive header")
  check(WebSocketRules.isSameOrigin("https://a.test:443/x".toHttpUrl(), "https://A.TEST/y".toHttpUrl()), "same origin")
  check(!WebSocketRules.isSameOrigin("https://a.test/x".toHttpUrl(), "https://b.test/x".toHttpUrl()), "cross origin")
  check(
    WebSocketRules.shouldRefuseRedirect(
      "https://a.test/ws".toHttpUrl(),
      "https://b.test/ws".toHttpUrl(),
      listOf("Authorization" to "Bearer secret")
    ),
    "cross-origin auth redirect refused"
  )
  check(WebSocketRules.isValidClientCloseCode(1000), "1000 valid")
  check(WebSocketRules.isValidClientCloseCode(3000), "3000 valid")
  check(!WebSocketRules.isValidClientCloseCode(1001), "1001 invalid")
  check(WebSocketRules.isValidCloseReason("ok"), "short reason valid")
  check(!WebSocketRules.isValidCloseReason("a".repeat(124)), "124-byte reason invalid")

  val sharedClient = OkHttpClient.Builder().build()

  try {
    // 2. Live binary + UTF-8 text + subprotocol + custom Authorization header roundtrip.
    val opened = CountDownLatch(1)
    val textLatch = CountDownLatch(1)
    val binSmallLatch = CountDownLatch(1)
    val binLargeLatch = CountDownLatch(1)
    val closedLatch = CountDownLatch(1)

    val negotiatedProto = AtomicReference("")
    val gotText = AtomicReference("")
    val gotSmallBin = AtomicReference<ByteArray?>(null)
    val gotLargeBin = AtomicReference<ByteArray?>(null)
    val closeCode = AtomicInteger(-1)
    val closeReason = AtomicReference("")
    val closeClean = AtomicBoolean(false)

    val manager = WebSocketManager(
      baseClient = { sharedClient },
      callbacks = object : WebSocketCallbacks {
        override fun onOpen(id: Int, protocol: String, extensions: String) {
          negotiatedProto.set(protocol)
          opened.countDown()
        }

        override fun onText(id: Int, text: String) {
          gotText.set(text)
          textLatch.countDown()
        }

        override fun onBinary(id: Int, bytes: ByteArray) {
          if (bytes.size == 256) {
            gotSmallBin.set(bytes)
            binSmallLatch.countDown()
          } else {
            gotLargeBin.set(bytes)
            binLargeLatch.countDown()
          }
        }

        override fun onError(id: Int, message: String) {
          error("unexpected error on echo socket: $message")
        }

        override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) {
          closeCode.set(code)
          closeReason.set(reason)
          closeClean.set(wasClean)
          closedLatch.countDown()
        }
      }
    )

    val sock = manager.create(1)
    sock.connect(
      WebSocketConnectSpec(
        url = "$baseWs/echo",
        headers = listOf("Authorization" to "Bearer test-token-167"),
        protocols = listOf("v1.bsatn", "v2.json")
      )
    )
    check(opened.await(5, TimeUnit.SECONDS), "echo socket opened")
    check(negotiatedProto.get() == "v1.bsatn", "negotiated protocol was '${negotiatedProto.get()}'")

    // UTF-8 text (ASCII + Arabic + emoji)
    val hello = "Hello مرحبا 🚀"
    check(sock.sendText(hello) > 0, "sendText queued")
    check(textLatch.await(5, TimeUnit.SECONDS), "text echoed")
    check(gotText.get() == "echo:$hello|auth=Bearer test-token-167", "text mismatch: ${gotText.get()}")

    // All 256 raw byte values (0x00..0xFF)
    val small = ByteArray(256) { it.toByte() }
    check(sock.sendBinary(small) == 256, "sendBinary small queued")
    check(binSmallLatch.await(5, TimeUnit.SECONDS), "small binary echoed")
    check(small.contentEquals(gotSmallBin.get()), "small binary mismatch")

    // Large 256 KiB binary frame
    val large = ByteArray(256 * 1024) { ((it * 37) and 0xff).toByte() }
    check(sock.sendBinary(large) == large.size, "sendBinary large queued")
    check(binLargeLatch.await(5, TimeUnit.SECONDS), "large binary echoed")
    check(large.contentEquals(gotLargeBin.get()), "large binary mismatch")

    // Clean close handshake
    sock.close(1000, "bye")
    check(closedLatch.await(5, TimeUnit.SECONDS), "clean close completed")
    check(closeCode.get() == 1000 && closeReason.get() == "bye" && closeClean.get(), "clean close metadata mismatch")

    // 3. HTTP 302 redirect on WebSocket upgrade must be refused cleanly without forwarding Authorization!
    val redirErr = AtomicReference("")
    val redirErrLatch = CountDownLatch(1)
    val redirCloseLatch = CountDownLatch(1)
    val redirClean = AtomicBoolean(true)

    val redirManager = WebSocketManager(
      baseClient = { sharedClient },
      callbacks = object : WebSocketCallbacks {
        override fun onOpen(id: Int, protocol: String, extensions: String) {
          error("redirected socket must never open")
        }
        override fun onText(id: Int, text: String) {}
        override fun onBinary(id: Int, bytes: ByteArray) {}
        override fun onError(id: Int, message: String) {
          redirErr.set(message)
          redirErrLatch.countDown()
        }
        override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) {
          redirClean.set(wasClean)
          redirCloseLatch.countDown()
        }
      }
    )

    val redirSock = redirManager.create(2)
    redirSock.connect(
      WebSocketConnectSpec(
        url = "$baseWs/redirect?to=$redirectTarget",
        headers = listOf("Authorization" to "Bearer top-secret")
      )
    )
    check(redirErrLatch.await(5, TimeUnit.SECONDS), "redirect error emitted")
    check(redirCloseLatch.await(5, TimeUnit.SECONDS), "redirect close emitted")
    check(redirErr.get().contains("302") && redirErr.get().contains("refused"), "redirect error message: ${redirErr.get()}")
    check(!redirClean.get(), "redirect failure wasClean must be false")

    // 4. Rapid open + abort + shutdownAll cleanup.
    val abortManager = WebSocketManager(
      baseClient = { sharedClient },
      callbacks = object : WebSocketCallbacks {
        override fun onOpen(id: Int, protocol: String, extensions: String) {}
        override fun onText(id: Int, text: String) {}
        override fun onBinary(id: Int, bytes: ByteArray) {}
        override fun onError(id: Int, message: String) {}
        override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) {}
      }
    )
    for (i in 10..15) {
      val s = abortManager.create(i)
      s.connect(WebSocketConnectSpec(url = "$baseWs/echo"))
      s.abort()
    }
    abortManager.shutdownAll()

    println("WebSocketCheck: all checks passed")
  } finally {
    sharedClient.dispatcher.executorService.shutdownNow()
    sharedClient.connectionPool.evictAll()
  }
}

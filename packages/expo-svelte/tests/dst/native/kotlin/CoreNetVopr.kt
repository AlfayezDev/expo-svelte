package expo.modules.sveltecore

import expo.modules.sveltedst.Digest
import expo.modules.sveltedst.NativeSuiteReport
import expo.modules.sveltedst.SimRng
import expo.modules.sveltedst.checkInv
import expo.modules.sveltedst.wantProbe
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okio.Buffer
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

object CoreNetVopr {
  /** Minimal in-process RFC 6455 loopback server so REAL OkHttp drives REAL WebSocketClient.kt! */
  private class MiniWsServer(private val onAccept: (String, OutputStream) -> Unit) : AutoCloseable {
    val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val port: Int = server.localPort
    @Volatile var running = true
    private val thread = Thread {
      while (running) {
        val sock = try { server.accept() } catch (_: Exception) { break }
        Thread {
          try {
            sock.soTimeout = 3000
            val reader = BufferedReader(InputStreamReader(sock.getInputStream()))
            val reqLine = reader.readLine() ?: return@Thread
            val path = reqLine.split(" ").getOrNull(1) ?: "/"
            var key = ""
            while (true) {
              val line = reader.readLine() ?: break
              if (line.isEmpty()) break
              if (line.lowercase().startsWith("sec-websocket-key:")) {
                key = line.substringAfter(":").trim()
              }
            }
            val out = sock.getOutputStream()
            if (path == "/redirect") {
              out.write("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:$port/ok\r\nContent-Length: 0\r\n\r\n".toByteArray())
              out.flush()
              return@Thread
            }
            val sha1 = MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray())
            val accept = Base64.getEncoder().encodeToString(sha1)
            out.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
            out.flush()
            onAccept(path, out)
            Thread.sleep(60)
          } catch (_: Exception) {
          } finally {
            try { sock.close() } catch (_: Exception) {}
          }
        }.apply { isDaemon = true; start() }
      }
    }.apply { isDaemon = true; start() }

    override fun close() {
      running = false
      try { server.close() } catch (_: Exception) {}
    }
  }

  private fun writeServerTextFrame(out: OutputStream, text: String) {
    val payload = text.toByteArray(Charsets.UTF_8)
    out.write(0x81) // FIN + text opcode
    when {
      payload.size < 126 -> out.write(payload.size)
      else -> {
        out.write(126)
        out.write((payload.size shr 8) and 0xFF)
        out.write(payload.size and 0xFF)
      }
    }
    out.write(payload)
    out.flush()
  }

  /**
   * Inline synchronous ExecutorService: makes REAL OkHttp execute the handshake on the calling
   * thread inside `client.newWebSocket()`, deterministically exposing `onOpen`-before-`ws = created`!
   */
  private class InlineExecutorService : AbstractExecutorService() {
    @Volatile private var down = false
    override fun shutdown() { down = true }
    override fun shutdownNow(): MutableList<Runnable> { down = true; return mutableListOf() }
    override fun isShutdown(): Boolean = down
    override fun isTerminated(): Boolean = down
    override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = true
    override fun execute(command: Runnable) { command.run() }
  }

  /**
   * Suite `ws`: Drives REAL `WebSocketClient.kt` + `WebSocketRules.kt` against REAL OkHttp!
   * Tests URL/header validation, 302 redirect refusal, clean open/frame/close, and (in hunt mode)
   * BUG-KT-08 (synchronous onOpen before `ws = created`) + BUG-KT-09 (trailing frame after 1009 oversize close).
   */
  fun runWebSocket(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    val openCount = AtomicInteger(0)
    val textCount = AtomicInteger(0)
    val closeCount = AtomicInteger(0)

    val server = MiniWsServer { path, out ->
      when (path) {
        "/oversize" -> {
          // Send 64-byte frame (> maxMessageSize=16), IMMEDIATELY followed by a 5-byte trailing frame!
          writeServerTextFrame(out, "X".repeat(64))
          writeServerTextFrame(out, "trail")
        }
        "/ok" -> {
          writeServerTextFrame(out, "hello")
        }
      }
    }

    try {
      // 1. Deterministic pure rules & URL/header fuzzing across `steps` iterations.
      var validUrls = 0
      for (i in 1..steps) {
        val url = when (rng.int(0, 3)) {
          0 -> "wss://example.test/chat/$i"
          1 -> "ws://127.0.0.1:${server.port}/ok"
          2 -> "http://invalid-scheme/$i"
          else -> "wss://example.test/bad#fragment"
        }
        if (WebSocketRules.parseUpgradeUrl(url) != null) validUrls++
        val code = rng.int(995, 5005)
        WebSocketRules.isValidClientCloseCode(code)
      }

      // 2. Real OkHttp redirect refusal check (`followRedirects(false)`).
      val redirectClosed = CountDownLatch(1)
      var redirectErr = ""
      val stdClient = OkHttpClient()
      val stdManager = WebSocketManager(
        baseClient = { stdClient },
        callbacks = object : WebSocketCallbacks {
          override fun onOpen(id: Int, protocol: String, extensions: String) { openCount.incrementAndGet() }
          override fun onText(id: Int, text: String) { textCount.incrementAndGet() }
          override fun onBinary(id: Int, bytes: ByteArray) { textCount.incrementAndGet() }
          override fun onError(id: Int, message: String) { redirectErr = message }
          override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) {
            closeCount.incrementAndGet()
            redirectClosed.countDown()
          }
        },
      )
      val rSock = stdManager.create(1)
      rSock.connect(WebSocketConnectSpec("ws://127.0.0.1:${server.port}/redirect"))
      checkInv(redirectClosed.await(3, TimeUnit.SECONDS), "Redirect WS did not close")
      checkInv(redirectErr.contains("302"), "Expected 302 redirect refusal error, got '$redirectErr'")
      rSock.release()

      if (wantProbe(hunt, probe, "BUG-KT-08")) {
        var reentrantSend = 0
        var targetSock: ManagedSocket? = null
        val inlineClient = OkHttpClient.Builder().dispatcher(Dispatcher(InlineExecutorService())).build()
        val inlineMgr = WebSocketManager(
          baseClient = { inlineClient },
          callbacks = object : WebSocketCallbacks {
            override fun onOpen(id: Int, protocol: String, extensions: String) {
              reentrantSend = targetSock!!.sendText("hi-from-onOpen")
            }
            override fun onText(id: Int, text: String) {}
            override fun onBinary(id: Int, bytes: ByteArray) {}
            override fun onError(id: Int, message: String) {}
            override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) {}
          },
        )
        val s8 = inlineMgr.create(8)
        targetSock = s8
        s8.connect(WebSocketConnectSpec("ws://127.0.0.1:${server.port}/ok"))
        s8.release()
        checkInv(
          reentrantSend > 0,
          "[BUG-KT-08] WebSocketClient.connect() invoked onOpen before assigning ws field: re-entrant sendText returned $reentrantSend",
        )
      }

      if (wantProbe(hunt, probe, "BUG-KT-09")) {
        val trailingSeen = AtomicInteger(0)
        val doneOversize = CountDownLatch(1)
        val limMgr = WebSocketManager(
          baseClient = { stdClient },
          callbacks = object : WebSocketCallbacks {
            override fun onOpen(id: Int, protocol: String, extensions: String) {}
            override fun onText(id: Int, text: String) { trailingSeen.incrementAndGet() }
            override fun onBinary(id: Int, bytes: ByteArray) { trailingSeen.incrementAndGet() }
            override fun onError(id: Int, message: String) {}
            override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) { doneOversize.countDown() }
          },
        )
        val s9 = limMgr.create(9)
        s9.connect(WebSocketConnectSpec("ws://127.0.0.1:${server.port}/oversize", maxMessageSize = 16))
        doneOversize.await(2, TimeUnit.SECONDS)
        s9.release()
        checkInv(
          trailingSeen.get() == 0,
          "[BUG-KT-09] WebSocketClient delivered ${trailingSeen.get()} trailing frame(s) after oversize 1009 close",
        )
      }

      stdClient.dispatcher.executorService.shutdown()
      stdClient.connectionPool.evictAll()
      val digest = Digest().mix(validUrls).mix(closeCount.get()).hex()
      return NativeSuiteReport("ws", true, steps, digest)
    } finally {
      server.close()
    }
  }

  /**
   * Suite `body`: Drives REAL `BodyBuffer.kt`, `BlobData.kt`, and `Utf8.kt` with a deterministic
   * single-threaded seeded `Executor`!
   */
  fun runBodyBuffer(rng: SimRng, steps: Int, hunt: Boolean, probe: String): NativeSuiteReport {
    var verifiedBytes = 0L
    val alloc: Alloc = { n -> ByteBuffer.allocate(n) }

    if (wantProbe(hunt, probe, "BUG-KT-13")) {
      val tasks = ArrayDeque<Runnable>()
      val exec = Executor { r -> tasks.addLast(r) }
      val payload = ByteArray(128) { it.toByte() }
      val src = Buffer().write(payload)
      var released = 0
      val bb = BodyBuffer(src, { released++ }, exec, alloc, expectedLength = 64L, highWater = 32)
      var gotBytes: ByteBuffer? = null
      var gotErr: FetchError? = null
      bb.readAllBytes(alloc, object : Reply<ByteBuffer> {
        override fun resolve(value: ByteBuffer) { gotBytes = value }
        override fun reject(error: FetchError) { gotErr = error }
      })
      var guard = 0
      while (tasks.isNotEmpty() && guard++ < 10_000) tasks.removeFirst().run()
      checkInv(
        gotErr != null,
        "[BUG-KT-13] BodyBuffer.readAllBytes silently truncated 128-byte stream to expectedLength=64 bytes (got=${gotBytes?.remaining()}) instead of throwing Content-Length overrun error",
      )
    }

    for (step in 1..steps) {
      val tasks = ArrayDeque<Runnable>()
      val exec = Executor { r -> tasks.addLast(r) }
      fun drainExec() {
        var guard = 0
        while (tasks.isNotEmpty() && guard++ < 10_000) {
          tasks.removeFirst().run()
        }
        checkInv(tasks.isEmpty(), "BodyBuffer executor did not drain within bound")
      }

      val size = rng.int(1, 300)
      val payload = ByteArray(size) { ((it * 31 + step) and 0xFF).toByte() }
      val src = Buffer().write(payload)
      var released = 0
      val expectedLen = if (rng.bool(50)) size.toLong() else -1L
      val bb = BodyBuffer(src, { released++ }, exec, alloc, expectedLength = expectedLen, highWater = 64)
      bb.start()

      if (rng.bool(50)) {
        var out: ByteBuffer? = null
        var err: FetchError? = null
        bb.readAllBytes(alloc, object : Reply<ByteBuffer> {
          override fun resolve(value: ByteBuffer) { out = value }
          override fun reject(error: FetchError) { err = error }
        })
        drainExec()
        checkInv(err == null && out != null, "BodyBuffer.readAllBytes failed: $err")
        val actual = ByteArray(out!!.remaining())
        out!!.get(actual)
        checkInv(actual.contentEquals(payload), "BodyBuffer.readAllBytes payload mismatch")
      } else {
        val collected = ArrayList<Byte>()
        var done = false
        while (!done) {
          var settled = false
          var chunk: ByteBuffer? = null
          var err: FetchError? = null
          bb.read(rng.int(1, 48), object : Reply<ByteBuffer?> {
            override fun resolve(value: ByteBuffer?) { settled = true; chunk = value }
            override fun reject(error: FetchError) { settled = true; err = error }
          })
          drainExec()
          checkInv(settled && err == null, "BodyBuffer.read failed: $err")
          if (chunk == null) done = true
          else while (chunk!!.hasRemaining()) collected.add(chunk!!.get())
        }
        checkInv(collected.toByteArray().contentEquals(payload), "BodyBuffer streaming read payload mismatch")
      }
      checkInv(released == 1, "BodyBuffer release() called $released times (expected 1)")
      verifiedBytes += size

      val s = "hello-$step-\u0645\u0631\u062d\u0628\u0627"
      checkInv(Utf8.decode(Utf8.encode(s)) == s, "Utf8 roundtrip failed for $s")
    }

    val digest = Digest().mix(verifiedBytes).hex()
    return NativeSuiteReport("body", true, steps, digest)
  }
}

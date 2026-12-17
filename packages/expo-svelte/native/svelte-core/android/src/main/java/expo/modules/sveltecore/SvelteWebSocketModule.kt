package expo.modules.sveltecore

import com.facebook.react.modules.network.OkHttpClientProvider
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.sharedobjects.SharedObject
import expo.modules.kotlin.typedarray.TypedArray
import expo.modules.kotlin.types.OptimizedRecord

@OptimizedRecord
internal data class NativeWebSocketOptionsRecord(
  @Field val headers: List<Pair<String, String>> = emptyList(),
  @Field val protocols: List<String> = emptyList(),
  @Field val maxMessageSize: Int = WebSocketRules.DEFAULT_MAX_MESSAGE_SIZE
) : Record

/** One native WebSocket connection (`SharedObject`); GC release automatically cancels any abandoned socket. */
internal class NativeSocket(val managed: ManagedSocket) : SharedObject() {
  override fun sharedObjectDidRelease() {
    managed.release()
  }
}

/**
 * `SvelteWebSocket`: native zero-copy binary WebSocket module on Android (`#167`, sibling to `SvelteFetchModule`).
 *
 * Uses React Native's shared OkHttpClient (derived with `followRedirects(false)` and `readTimeout(0)`) and transfers
 * binary frames directly as `TypedArray` / `ByteArray` across JSI with zero Base64 encoding.
 */
class SvelteWebSocketModule : Module() {
  private val manager: WebSocketManager by lazy {
    WebSocketManager(
      baseClient = { OkHttpClientProvider.getOkHttpClient() },
      callbacks = object : WebSocketCallbacks {
        override fun onOpen(id: Int, protocol: String, extensions: String) {
          sendEvent("open", mapOf("id" to id, "protocol" to protocol, "extensions" to extensions))
        }

        override fun onText(id: Int, text: String) {
          sendEvent("message", mapOf("id" to id, "data" to text))
        }

        override fun onBinary(id: Int, bytes: ByteArray) {
          sendEvent("binary", mapOf("id" to id, "data" to bytes))
        }

        override fun onError(id: Int, message: String) {
          sendEvent("error", mapOf("id" to id, "message" to message))
        }

        override fun onClose(id: Int, code: Int, reason: String, wasClean: Boolean) {
          sendEvent("close", mapOf("id" to id, "code" to code, "reason" to reason, "wasClean" to wasClean))
        }
      }
    )
  }

  override fun definition() = ModuleDefinition {
    Name("SvelteWebSocket")
    Events("open", "message", "binary", "error", "close")

    OnDestroy {
      manager.shutdownAll()
    }

    Class("NativeSocket", NativeSocket::class) {
      Constructor { id: Int ->
        NativeSocket(manager.create(id))
      }

      Function("connect") { socket: NativeSocket, url: String, options: NativeWebSocketOptionsRecord ->
        socket.managed.connect(
          WebSocketConnectSpec(
            url = url,
            headers = options.headers,
            protocols = options.protocols,
            maxMessageSize = options.maxMessageSize
          )
        )
      }

      Function("sendText") { socket: NativeSocket, text: String ->
        socket.managed.sendText(text)
      }

      Function("sendBinary") { socket: NativeSocket, data: TypedArray ->
        // Honors exact `byteOffset` and `byteLength` on sliced JS Uint8Array views with zero Base64 encoding.
        val bytes = ByteArray(data.byteLength)
        if (bytes.isNotEmpty()) data.read(bytes, 0, bytes.size)
        socket.managed.sendBinary(bytes)
      }

      Function("close") { socket: NativeSocket, code: Int, reason: String ->
        socket.managed.close(code, reason)
      }

      Function("abort") { socket: NativeSocket ->
        socket.managed.abort()
      }
    }
  }
}

import ExpoModulesCore
import Foundation

/// One native WebSocket handle (`SharedObject`) on iOS; releasing on JS GC cleanly cancels the `URLSessionWebSocketTask`.
final class NativeSocket: SharedObject, @unchecked Sendable {
  let managed: ManagedWebSocket

  init(managed: ManagedWebSocket) {
    self.managed = managed
    super.init()
  }

  override func sharedObjectWillRelease() {
    managed.release()
  }

  deinit {
    managed.release()
  }
}

/// `SvelteWebSocket`: native zero-copy binary WebSocket module on iOS (`#167`, sibling to `SvelteFetchModule`).
///
/// Uses `URLSessionWebSocketTask`, transfers binary frames directly as `Data` / `Uint8Array` via JSI (zero Base64),
/// refuses HTTP upgrade redirects cleanly, and tears down all active sockets in `OnDestroy`.
public final class SvelteWebSocketModule: Module, WebSocketEventSink {
  private var session: WebSocketSession?

  private func ensureSession() -> WebSocketSession {
    if let session { return session }
    let created = WebSocketSession(sink: self)
    session = created
    return created
  }

  public func definition() -> ModuleDefinition {
    Name("SvelteWebSocket")
    Events("open", "message", "binary", "error", "close")

    OnDestroy {
      self.session?.shutdown()
      self.session = nil
    }

    Class(NativeSocket.self) {
      Constructor { (id: Int) in
        NativeSocket(managed: ManagedWebSocket(id: id, manager: self.ensureSession()))
      }

      Function("connect") { (socket: NativeSocket, url: String, options: NativeWebSocketOptionsRecord) in
        socket.managed.connect(url: url, options: options)
      }

      Function("sendText") { (socket: NativeSocket, text: String) -> Int in
        socket.managed.sendText(text)
      }

      Function("sendBinary") { (socket: NativeSocket, data: Data) -> Int in
        socket.managed.sendBinary(data)
      }

      Function("close") { (socket: NativeSocket, code: Int, reason: String) in
        socket.managed.close(code: code, reason: reason)
      }

      Function("abort") { (socket: NativeSocket) in
        socket.managed.abort()
      }
    }
  }

  func onOpen(id: Int, protocol protocolName: String, extensions: String) {
    sendEvent("open", ["id": id, "protocol": protocolName, "extensions": extensions])
  }

  func onText(id: Int, text: String) {
    sendEvent("message", ["id": id, "data": text])
  }

  func onBinary(id: Int, data: Data) {
    sendEvent("binary", ["id": id, "data": data])
  }

  func onError(id: Int, message: String) {
    sendEvent("error", ["id": id, "message": message])
  }

  func onClose(id: Int, code: Int, reason: String, wasClean: Bool) {
    sendEvent("close", ["id": id, "code": code, "reason": reason, "wasClean": wasClean])
  }
}

import ExpoModulesCore
import Foundation

/// `NativeWebSocketOptions` of the contract (`src/websocket/native.ts`).
struct NativeWebSocketOptionsRecord: Record {
  @Field var headers: [[String]] = []
  @Field var protocols: [String] = []
  @Field var maxMessageSize: Int = 16 * 1024 * 1024
}

/// Callbacks bridging `WebSocketSession` to `SvelteWebSocketModule.sendEvent`.
protocol WebSocketEventSink: AnyObject {
  func onOpen(id: Int, protocol: String, extensions: String)
  func onText(id: Int, text: String)
  func onBinary(id: Int, data: Data)
  func onError(id: Int, message: String)
  func onClose(id: Int, code: Int, reason: String, wasClean: Bool)
}

/// Shared `URLSession` hosting all active `URLSessionWebSocketTask` connections for `SvelteWebSocketModule` (`#167`).
///
/// Refuses HTTP upgrade redirects explicitly in `willPerformHTTPRedirection` (`completionHandler(nil)`) so
/// `Authorization`/`Cookie` headers can never leak across origins, delivers binary frames as raw `Data` (zero Base64),
/// and uses weak socket table entries so abandoned JS sockets release cleanly.
final class WebSocketSession: NSObject, URLSessionWebSocketDelegate, URLSessionTaskDelegate, @unchecked Sendable {
  private var session: URLSession?
  private let lock = NSLock()
  private var tasks: [Int: WeakSocket] = [:]
  private weak var sink: WebSocketEventSink?

  private struct WeakSocket {
    weak var value: ManagedWebSocket?
  }

  init(sink: WebSocketEventSink) {
    self.sink = sink
    super.init()
    let config = URLSessionConfiguration.default
    config.waitsForConnectivity = false
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 0
    let queue = OperationQueue()
    queue.name = "svelte.websocket.session"
    queue.maxConcurrentOperationCount = 1
    queue.qualityOfService = .userInitiated
    session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
  }

  func createTask(request: URLRequest, owner: ManagedWebSocket, maxMessageSize: Int) -> URLSessionWebSocketTask? {
    guard let session else { return nil }
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = maxMessageSize > 0 ? maxMessageSize : 16 * 1024 * 1024
    lock.lock()
    tasks[task.taskIdentifier] = WeakSocket(value: owner)
    lock.unlock()
    return task
  }

  func removeTask(_ task: URLSessionWebSocketTask) {
    lock.lock()
    tasks.removeValue(forKey: task.taskIdentifier)
    lock.unlock()
  }

  func shutdown() {
    lock.lock()
    let live = tasks.values.compactMap(\.value)
    tasks.removeAll()
    lock.unlock()
    for socket in live { socket.release() }
    session?.invalidateAndCancel()
    session = nil
  }

  private func owner(for task: URLSessionTask) -> ManagedWebSocket? {
    lock.lock()
    defer { lock.unlock() }
    return tasks[task.taskIdentifier]?.value
  }

  // MARK: URLSessionTaskDelegate

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // Refuse HTTP redirects on WebSocket upgrade so Authorization/Cookie headers are never forwarded across origins.
    owner(for: task)?.markRedirectRefused(status: response.statusCode)
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let socket = tasks.removeValue(forKey: task.taskIdentifier)?.value
    lock.unlock()
    socket?.handleCompletion(error: error)
  }

  // MARK: URLSessionWebSocketDelegate

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocolName: String?) {
    let extensions = (webSocketTask.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Sec-WebSocket-Extensions") ?? ""
    owner(for: webSocketTask)?.handleOpen(protocolName: protocolName ?? "", extensions: extensions)
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    let reasonText = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
    owner(for: webSocketTask)?.handlePeerClose(code: closeCode.rawValue, reason: reasonText)
  }

  func emitOpen(id: Int, protocolName: String, extensions: String) {
    sink?.onOpen(id: id, protocol: protocolName, extensions: extensions)
  }

  func emitText(id: Int, text: String) {
    sink?.onText(id: id, text: text)
  }

  func emitBinary(id: Int, data: Data) {
    sink?.onBinary(id: id, data: data)
  }

  func emitError(id: Int, message: String) {
    sink?.onError(id: id, message: message)
  }

  func emitClose(id: Int, code: Int, reason: String, wasClean: Bool) {
    sink?.onClose(id: id, code: code, reason: reason, wasClean: wasClean)
  }
}

/// Manages one `URLSessionWebSocketTask` lifecycle with thread-safe teardown and zero-Base64 binary frame delivery.
final class ManagedWebSocket: @unchecked Sendable {
  let id: Int
  private weak var manager: WebSocketSession?
  private let lock = NSLock()
  private var task: URLSessionWebSocketTask?
  private var closed = false
  private var redirectStatus: Int?

  init(id: Int, manager: WebSocketSession) {
    self.id = id
    self.manager = manager
  }

  func connect(url rawUrl: String, options: NativeWebSocketOptionsRecord) {
    guard !rawUrl.contains("#"),
          let parsed = URL(string: rawUrl),
          let scheme = parsed.scheme?.lowercased(),
          scheme == "ws" || scheme == "wss"
    else {
      failAndClose(message: "Invalid WebSocket URL: \(rawUrl)")
      return
    }
    guard let manager else {
      failAndClose(message: "WebSocket session is unavailable")
      return
    }

    var request = URLRequest(url: parsed)
    var hasProtocolHeader = false
    for pair in options.headers where pair.count >= 2 {
      let name = pair[0]
      let value = pair[1]
      if name.caseInsensitiveCompare("Sec-WebSocket-Protocol") == .orderedSame {
        hasProtocolHeader = true
      }
      request.addValue(value, forHTTPHeaderField: name)
    }
    if !hasProtocolHeader && !options.protocols.isEmpty {
      request.setValue(options.protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol")
    }

    guard let newTask = manager.createTask(request: request, owner: self, maxMessageSize: options.maxMessageSize) else {
      failAndClose(message: "WebSocket session shut down")
      return
    }

    lock.lock()
    if closed {
      lock.unlock()
      manager.removeTask(newTask)
      newTask.cancel()
      return
    }
    task = newTask
    lock.unlock()
    newTask.resume()
  }

  func sendText(_ text: String) -> Int {
    guard let active = currentTask() else { return -1 }
    let byteCount = text.utf8.count
    active.send(.string(text)) { [weak self] error in
      if let error { self?.handleTransportError(error) }
    }
    return byteCount
  }

  func sendBinary(_ data: Data) -> Int {
    guard let active = currentTask() else { return -1 }
    let byteCount = data.count
    active.send(.data(data)) { [weak self] error in
      if let error { self?.handleTransportError(error) }
    }
    return byteCount
  }

  func close(code: Int, reason: String) {
    guard let active = currentTask() else {
      abort()
      return
    }
    let closeCode = URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure
    let reasonData = reason.isEmpty ? nil : reason.data(using: .utf8)
    active.cancel(with: closeCode, reason: reasonData)
  }

  func abort() {
    lock.lock()
    let active = task
    let shouldEmit = !closed
    closed = true
    task = nil
    lock.unlock()
    if let active {
      manager?.removeTask(active)
      active.cancel()
    }
    if shouldEmit {
      manager?.emitClose(id: id, code: 1006, reason: "", wasClean: false)
    }
  }

  func release() {
    lock.lock()
    let active = task
    closed = true
    task = nil
    lock.unlock()
    if let active {
      manager?.removeTask(active)
      active.cancel()
    }
  }

  func markRedirectRefused(status: Int) {
    lock.lock()
    redirectStatus = status
    lock.unlock()
  }

  func handleOpen(protocolName: String, extensions: String) {
    lock.lock()
    let alive = !closed
    lock.unlock()
    guard alive else { return }
    manager?.emitOpen(id: id, protocolName: protocolName, extensions: extensions)
    receiveNext()
  }

  func handlePeerClose(code: Int, reason: String) {
    lock.lock()
    let shouldEmit = !closed
    closed = true
    let active = task
    task = nil
    lock.unlock()
    if let active { manager?.removeTask(active) }
    if shouldEmit {
      manager?.emitClose(id: id, code: code, reason: reason, wasClean: true)
    }
  }

  func handleCompletion(error: Error?) {
    lock.lock()
    let shouldEmit = !closed
    let refusedRedirect = redirectStatus
    closed = true
    task = nil
    lock.unlock()
    guard shouldEmit else { return }
    if let status = refusedRedirect {
      let msg = "HTTP \(status) redirect refused on WebSocket upgrade"
      manager?.emitError(id: id, message: msg)
      manager?.emitClose(id: id, code: 1006, reason: msg, wasClean: false)
      return
    }
    if let error {
      let msg = error.localizedDescription
      manager?.emitError(id: id, message: msg)
      manager?.emitClose(id: id, code: 1006, reason: msg, wasClean: false)
    } else {
      manager?.emitClose(id: id, code: 1000, reason: "", wasClean: true)
    }
  }

  private func receiveNext() {
    guard let active = currentTask() else { return }
    active.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let message):
        switch message {
        case .string(let text):
          self.manager?.emitText(id: self.id, text: text)
        case .data(let data):
          self.manager?.emitBinary(id: self.id, data: data)
        @unknown default:
          break
        }
        self.receiveNext()
      case .failure(let error):
        self.handleTransportError(error)
      }
    }
  }

  private func handleTransportError(_ error: Error) {
    lock.lock()
    let shouldEmit = !closed
    let refusedRedirect = redirectStatus
    closed = true
    let active = task
    task = nil
    lock.unlock()
    if let active { manager?.removeTask(active) }
    guard shouldEmit else { return }
    let msg = refusedRedirect.map { "HTTP \($0) redirect refused on WebSocket upgrade" } ?? error.localizedDescription
    manager?.emitError(id: id, message: msg)
    manager?.emitClose(id: id, code: 1006, reason: msg, wasClean: false)
  }

  private func failAndClose(message: String) {
    lock.lock()
    let shouldEmit = !closed
    closed = true
    task = nil
    lock.unlock()
    guard shouldEmit else { return }
    manager?.emitError(id: id, message: message)
    manager?.emitClose(id: id, code: 1006, reason: message, wasClean: false)
  }

  private func currentTask() -> URLSessionWebSocketTask? {
    lock.lock()
    defer { lock.unlock() }
    return closed ? nil : task
  }
}

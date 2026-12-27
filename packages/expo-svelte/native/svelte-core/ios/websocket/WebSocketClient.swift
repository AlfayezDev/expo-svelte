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

/// Shared `URLSession` hosting all active `URLSessionWebSocketTask` connections for `SvelteWebSocketModule`.
///
/// Refuses HTTP upgrade redirects in `willPerformHTTPRedirection` (`completionHandler(nil)`) so
/// `Authorization`/`Cookie` headers can never leak across origins, delivers binary frames as raw `Data` (zero Base64),
/// and uses weak socket table entries so abandoned JS sockets release on GC.
final class WebSocketSession: NSObject, URLSessionWebSocketDelegate, URLSessionTaskDelegate, @unchecked Sendable {
  private var session: URLSession?
  private let lock = NSLock()
  private var tasks: [Int: WeakSocket] = [:]
  weak var sink: WebSocketEventSink?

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
    socket?.handleCompletion(error: error, task: task)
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
}

/// Manages one `URLSessionWebSocketTask` lifecycle with thread-safe teardown and zero-Base64 binary frame delivery.
final class ManagedWebSocket: @unchecked Sendable {
  let id: Int
  private weak var manager: WebSocketSession?
  private let lock = NSLock()
  private var task: URLSessionWebSocketTask?
  private var closed = false
  private var redirectStatus: Int?
  private var pendingTransportError: Error?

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
      if let error { self?.handleTaskIOError(error, from: active) }
    }
    return byteCount
  }

  func sendBinary(_ data: Data) -> Int {
    guard let active = currentTask() else { return -1 }
    let byteCount = data.count
    active.send(.data(data)) { [weak self] error in
      if let error { self?.handleTaskIOError(error, from: active) }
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
    pendingTransportError = nil
    task = nil
    lock.unlock()
    if let active {
      manager?.removeTask(active)
      active.cancel()
    }
    if shouldEmit {
      manager?.sink?.onClose(id: id, code: 1006, reason: "", wasClean: false)
    }
  }

  func release() {
    lock.lock()
    let active = task
    closed = true
    pendingTransportError = nil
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
    manager?.sink?.onOpen(id: id, protocol: protocolName, extensions: extensions)
    receiveNext()
  }

  func handlePeerClose(code: Int, reason: String) {
    lock.lock()
    let shouldEmit = !closed
    closed = true
    pendingTransportError = nil
    let active = task
    task = nil
    lock.unlock()
    if let active { manager?.removeTask(active) }
    if shouldEmit {
      manager?.sink?.onClose(id: id, code: code, reason: reason, wasClean: true)
    }
  }

  func handleCompletion(error: Error?, task completedTask: URLSessionTask) {
    lock.lock()
    let shouldEmit = !closed
    let refusedRedirect = redirectStatus
    let deferredError = pendingTransportError
    pendingTransportError = nil
    closed = true
    task = nil
    lock.unlock()
    guard shouldEmit else { return }
    if let status = refusedRedirect {
      let msg = "HTTP \(status) redirect refused on WebSocket upgrade"
      manager?.sink?.onError(id: id, message: msg)
      manager?.sink?.onClose(id: id, code: 1006, reason: msg, wasClean: false)
      return
    }
    if let wsTask = completedTask as? URLSessionWebSocketTask, wsTask.closeCode != .invalid {
      let reasonText = wsTask.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
      manager?.sink?.onClose(id: id, code: wsTask.closeCode.rawValue, reason: reasonText, wasClean: true)
      return
    }
    if let resolvedError = error ?? deferredError {
      let msg = resolvedError.localizedDescription
      manager?.sink?.onError(id: id, message: msg)
      manager?.sink?.onClose(id: id, code: 1006, reason: msg, wasClean: false)
    } else {
      manager?.sink?.onClose(id: id, code: 1000, reason: "", wasClean: true)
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
          self.manager?.sink?.onText(id: self.id, text: text)
        case .data(let data):
          self.manager?.sink?.onBinary(id: self.id, data: data)
        @unknown default:
          break
        }
        self.receiveNext()
      case .failure(let error):
        self.handleTaskIOError(error, from: active)
      }
    }
  }

  private func handleTaskIOError(_ error: Error, from sourceTask: URLSessionWebSocketTask) {
    // On Apple URLSessionWebSocketTask, a pending `receive` frequently fails with ENOTCONN (POSIX 57)
    // BEFORE `urlSession(_:webSocketTask:didCloseWith:reason:)` runs when the peer sends an RFC 6455
    // Close frame (e.g. 1011 / 1000). Honor `sourceTask.closeCode` immediately when present; otherwise
    // defer abnormal `1006` emission to `didCloseWith` / `didCompleteWithError` so peer close codes
    // are never clobbered into `1006` (#190).
    if sourceTask.closeCode != .invalid {
      let reasonText = sourceTask.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
      handlePeerClose(code: sourceTask.closeCode.rawValue, reason: reasonText)
      return
    }
    lock.lock()
    let alive = !closed && (task === sourceTask)
    if alive && pendingTransportError == nil {
      pendingTransportError = error
    }
    lock.unlock()
    guard alive else { return }
    if sourceTask.state == .running {
      let nsErr = error as NSError
      let isOversize = (nsErr.domain == NSPOSIXErrorDomain && nsErr.code == Int(EMSGSIZE))
        || (nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorDataLengthExceedsMaximum)
      if isOversize {
        sourceTask.cancel()
      }
    }
  }

  private func failAndClose(message: String) {
    lock.lock()
    let shouldEmit = !closed
    closed = true
    task = nil
    lock.unlock()
    guard shouldEmit else { return }
    manager?.sink?.onError(id: id, message: message)
    manager?.sink?.onClose(id: id, code: 1006, reason: message, wasClean: false)
  }

  private func currentTask() -> URLSessionWebSocketTask? {
    lock.lock()
    defer { lock.unlock() }
    return closed ? nil : task
  }
}

import CryptoKit
import ExpoModulesCore
import Foundation

/// One HTTPS request issued by JavaScript. Exactly one body source may be set.
struct TransportRequest: Record {
  @Field var url: String = ""
  @Field var method: String = "GET"
  @Field var headers: [String: String] = [:]
  /// UTF-8 text body (JSON).
  @Field var body: String?
  /// Binary body encoded as base64.
  @Field var bodyBase64: String?
  /// file:// URI streamed from disk (attachments).
  @Field var bodyFile: String?
  /// Lower-case hex SHA-256 of the expected leaf certificate (self-signed local workspaces).
  @Field var pin: String?
  @Field var relay: String?
  @Field var deviceKey: String?
  /// "text" (default), "base64" or "file".
  @Field var responseType: String = "text"
  /// Suggested file name for "file" responses.
  @Field var fileName: String?
  @Field var downloadId: String?
  /// Immutable content key: a cached "file" response is returned without a request.
  @Field var cacheKey: String?
  @Field var timeout: Double = 60
}

/// Failures cross the bridge as "CODE: detail" so JavaScript can branch on the code.
final class TransportFailure: GenericException<String> {
  override var reason: String { param }
}

/// Key for certificate pins: "host:port" with the HTTPS default port.
func pinKey(host: String, port: Int?) -> String {
  "\(host.lowercased()):\(port ?? 443)"
}

/// Thread-safe pins registered by requests, plus the last mismatching fingerprint per host.
final class PinStore: @unchecked Sendable {
  static let shared = PinStore()
  private var pins: [String: String] = [:]
  private var mismatches: [String: String] = [:]
  private let lock = NSLock()

  func set(_ key: String, _ pin: String) {
    lock.lock(); defer { lock.unlock() }
    pins[key] = pin.lowercased()
  }
  func pin(for key: String) -> String? {
    lock.lock(); defer { lock.unlock() }
    return pins[key]
  }
  func recordMismatch(_ key: String, _ actual: String) {
    lock.lock(); defer { lock.unlock() }
    mismatches[key] = actual
  }
  func takeMismatch(_ key: String) -> String? {
    lock.lock(); defer { lock.unlock() }
    return mismatches.removeValue(forKey: key)
  }
}

/// Probe the named HTTPS origin with no credentials and stop at the TLS handshake.
final class CertificateProbe: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  var fingerprint: String?
  var trusted = false
  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    if let trust = challenge.protectionSpace.serverTrust,
       let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first {
      fingerprint = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
      trusted = SecTrustEvaluateWithError(trust, nil)
    }
    completionHandler(.cancelAuthenticationChallenge, nil)
  }
}

/// Trusts a pinned host only when its leaf certificate matches the paired fingerprint;
/// hosts without a pin use the system trust store (cloud workspaces).
class PinningDelegate: NSObject, URLSessionTaskDelegate {
  var relayTLS: RelayTLS?

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    if let relayTLS { relayTLS.authenticate(challenge, completionHandler); return }
    let space = challenge.protectionSpace
    guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    let key = pinKey(host: space.host, port: space.port)
    guard let expected = PinStore.shared.pin(for: key) else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    let actual = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
    if actual == expected {
      completionHandler(.useCredential, URLCredential(trust: trust))
    } else {
      PinStore.shared.recordMismatch(key, actual)
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }
}

/// One disk download observes cumulative byte counts on the existing pinned direct or Relay session.
final class FileDownload: @unchecked Sendable {
  private var observation: NSKeyValueObservation?
  /// Move URLSession’s temporary file before its completion handler returns.
  func download(_ request: URLRequest, session: URLSession, progress: ((Int64) -> Void)?) async throws -> (URL, URLResponse) {
    try await withCheckedThrowingContinuation { continuation in
      let task = session.downloadTask(with: request) { location, response, error in
        self.observation?.invalidate()
        continuation.resume(with: Result {
          if let error { throw error }
          guard let location, let response else { throw URLError(.badServerResponse) }
          let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
          try FileManager.default.moveItem(at: location, to: url)
          return (url, response)
        })
      }
      if let progress {
        var lastReport = 0.0
        observation = task.observe(\.countOfBytesReceived, options: .new) { value, _ in
          let now = ProcessInfo.processInfo.systemUptime
          if now - lastReport >= 0.15 || value.countOfBytesReceived == value.countOfBytesExpectedToReceive {
            lastReport = now
            progress(value.countOfBytesReceived)
          }
        }
      }
      task.resume()
    }
  }
}
/// Server-sent events: parses "event:" / "data:" blocks and reports each to JavaScript.
final class StreamDelegate: PinningDelegate, URLSessionDataDelegate, @unchecked Sendable {
  private struct StreamState {
    let id: String
    let key: String
    var status = 0
    var buffer = Data()
  }
  private var streams: [Int: StreamState] = [:]
  private let lock = NSLock()
  var onEvent: (String, String, String) -> Void = { _, _, _ in }
  var onEnd: (String, Int, String?) -> Void = { _, _, _ in }

  func register(_ task: URLSessionTask, id: String, key: String) {
    lock.lock(); defer { lock.unlock() }
    streams[task.taskIdentifier] = StreamState(id: id, key: key)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    lock.lock()
    streams[dataTask.taskIdentifier]?.status = (response as? HTTPURLResponse)?.statusCode ?? 0
    lock.unlock()
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    var blocks: [(String, Data)] = []
    lock.lock()
    if var state = streams[dataTask.taskIdentifier] {
      state.buffer.append(data)
      // Events end with a blank line; tolerate CRLF framing.
      while let range = Self.eventBoundary(in: state.buffer) {
        blocks.append((state.id, state.buffer.subdata(in: state.buffer.startIndex..<range.lowerBound)))
        state.buffer.removeSubrange(state.buffer.startIndex..<range.upperBound)
      }
      streams[dataTask.taskIdentifier] = state
    }
    lock.unlock()
    for (id, block) in blocks {
      guard let text = String(data: block, encoding: .utf8) else { continue }
      var event = "message"
      var lines: [String] = []
      for line in text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
        if line.hasPrefix(":") { continue }
        if line.hasPrefix("event:") { event = line.dropFirst(6).trimmingCharacters(in: .whitespaces) }
        else if line.hasPrefix("data:") {
          var value = line.dropFirst(5)
          if value.hasPrefix(" ") { value = value.dropFirst() }
          lines.append(String(value))
        }
      }
      if !lines.isEmpty || event != "message" { onEvent(id, event, lines.joined(separator: "\n")) }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let state = streams.removeValue(forKey: task.taskIdentifier)
    lock.unlock()
    guard let state else { return }
    var message: String?
    if let mismatch = PinStore.shared.takeMismatch(state.key) {
      message = "PIN_MISMATCH: \(mismatch)"
    } else if let error = error as NSError?, error.code != NSURLErrorCancelled {
      message = "NETWORK: \(error.localizedDescription) (\(error.code))"
    }
    onEnd(state.id, state.status, message)
  }

  private static func eventBoundary(in data: Data) -> Range<Data.Index>? {
    let lf = data.range(of: Data([0x0A, 0x0A]))
    let crlf = data.range(of: Data([0x0D, 0x0A, 0x0D, 0x0A]))
    switch (lf, crlf) {
    case let (a?, b?): return a.lowerBound <= b.lowerBound ? a : b
    case let (a?, nil): return a
    case let (nil, b?): return b
    default: return nil
    }
  }
}

public class BatonTransportModule: Module {
  private let requestDelegate = PinningDelegate()
  private let streamDelegate = StreamDelegate()
  private lazy var requestSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.waitsForConnectivity = false
    return URLSession(configuration: configuration, delegate: requestDelegate, delegateQueue: nil)
  }()
  private lazy var streamSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    // The server sends a heartbeat every 15 seconds; longer silence means a dead link.
    configuration.timeoutIntervalForRequest = 60
    configuration.timeoutIntervalForResource = 60 * 60 * 24
    return URLSession(configuration: configuration, delegate: streamDelegate, delegateQueue: nil)
  }()
  private var streamTasks: [String: URLSessionDataTask] = [:]
  private let streamLock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("BatonTransport")
    Function("armCrash") { (id: String) in FatalMarker.arm(id) }
    Function("markFatal") { (reason: String) in FatalMarker.write(reason) }
    Events("onStreamEvent", "onStreamEnd", "onFileProgress")

    OnCreate {
      self.streamDelegate.onEvent = { [weak self] id, event, data in
        self?.sendEvent("onStreamEvent", ["id": id, "event": event, "data": data])
      }
      self.streamDelegate.onEnd = { [weak self] id, status, error in
        guard let self else { return }
        self.streamLock.lock()
        self.streamTasks.removeValue(forKey: id)
        self.streamLock.unlock()
        self.sendEvent("onStreamEnd", ["id": id, "status": status, "error": error])
      }
    }

    AsyncFunction("inspectCertificate") { (origin: String) async throws -> [String: Any] in
      guard let url = URL(string: origin), url.scheme == "https", url.host != nil else { throw TransportFailure("INVALID_URL") }
      let probe = CertificateProbe()
      let config = URLSessionConfiguration.ephemeral
      config.timeoutIntervalForRequest = 15
      let session = URLSession(configuration: config, delegate: probe, delegateQueue: nil)
      defer { session.invalidateAndCancel() }
      do { _ = try await session.data(from: url) }
      catch { if probe.fingerprint == nil { throw error } }
      guard let fingerprint = probe.fingerprint else { throw TransportFailure("无法读取服务器证书") }
      return ["fingerprint":fingerprint, "trusted":probe.trusted]
    }

    AsyncFunction("newDeviceKey") { UUID().uuidString.lowercased().replacingOccurrences(of:"-",with:"") }
    AsyncFunction("removeDeviceKey") { (key: String) in RelayDeviceKey.remove(key) }

    // The phone's own Wi-Fi/cellular IPv4 (en0 preferred). A Relay behind Docker
    // NAT only sees its gateway, so the Mac displays this device-reported value.
    AsyncFunction("localAddress") { () -> String? in
      var interfaces: UnsafeMutablePointer<ifaddrs>?
      guard getifaddrs(&interfaces) == 0 else { return nil }
      defer { freeifaddrs(interfaces) }
      var fallback: String?
      var item = interfaces
      while let current = item {
        let entry = current.pointee
        item = entry.ifa_next
        guard let addr = entry.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET),
              entry.ifa_flags & UInt32(IFF_UP) != 0, entry.ifa_flags & UInt32(IFF_LOOPBACK) == 0 else { continue }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
        let ip = String(cString: host)
        if String(cString: entry.ifa_name) == "en0" { return ip }
        if fallback == nil { fallback = ip }
      }
      return fallback
    }

    AsyncFunction("request") { (options: TransportRequest) async throws -> [String: Any?] in
      try await self.perform(options)
    }

    Function("openStream") { (id: String, options: TransportRequest) throws in
      let request = try self.prepare(options)
      var session = self.streamSession
      var delegate = self.streamDelegate
      if let relay = try self.relay(options, request) {
        let dedicated = StreamDelegate()
        dedicated.relayTLS = relay
        dedicated.onEvent = self.streamDelegate.onEvent
        dedicated.onEnd = self.streamDelegate.onEnd
        session = URLSession(configuration:try relay.configuration(),delegate:dedicated,delegateQueue:nil)
        delegate = dedicated
      }
      let task = session.dataTask(with: request)
      delegate.register(task, id: id, key: pinKey(host: request.url?.host ?? "", port: request.url?.port))
      self.streamLock.lock()
      self.streamTasks[id]?.cancel()
      self.streamTasks[id] = task
      self.streamLock.unlock()
      task.resume()
      if options.relay != nil { session.finishTasksAndInvalidate() }
    }

    Function("closeStream") { (id: String) in
      self.streamLock.lock()
      let task = self.streamTasks.removeValue(forKey: id)
      self.streamLock.unlock()
      task?.cancel()
    }

    AsyncFunction("clearCache") { () throws in
      let directory = Self.cacheDirectory()
      if FileManager.default.fileExists(atPath: directory.path) {
        try FileManager.default.removeItem(at: directory)
      }
    }

    OnDestroy {
      self.requestSession.invalidateAndCancel()
      self.streamSession.invalidateAndCancel()
    }
  }

  /// Validate the URL, register its pin and build the URLRequest (without body).
  private func prepare(_ options: TransportRequest) throws -> URLRequest {
    guard let url = URL(string: options.url), (url.scheme == "https" || (url.scheme == "http" && options.pin == nil)), let host = url.host, !host.isEmpty else {
      throw TransportFailure("INVALID_URL: \(options.url.prefix(80))")
    }
    if options.relay == nil, let pin = options.pin {
      guard pin.range(of: "^[a-fA-F0-9]{64}$", options: .regularExpression) != nil else {
        throw TransportFailure("INVALID_PIN: certificate fingerprint must be 64 hex characters")
      }
      PinStore.shared.set(pinKey(host: host, port: url.port), pin)
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: options.timeout)
    request.httpMethod = options.method.uppercased()
    for (name, value) in options.headers { request.setValue(value, forHTTPHeaderField: name) }
    return request
  }

  private func relay(_ options: TransportRequest, _ request: URLRequest) throws -> RelayTLS? {
    guard let origin = options.relay else { return nil }
    guard let url = request.url, let pin = options.pin, let key = options.deviceKey else { throw RelayTLSFailure.invalid }
    return try RelayTLS(origin:origin,url:url,pin:pin,key:key,create:url.path == "/relay/redeem")
  }
  private func perform(_ options: TransportRequest) async throws -> [String: Any?] {
    var request = try prepare(options)
    let key = pinKey(host: request.url?.host ?? "", port: request.url?.port)
    // Credentials always use a fresh TLS connection with the leaf observed at login.
    let loginSession = request.url?.path == "/login" ? URLSession(configuration: .ephemeral, delegate: requestDelegate, delegateQueue: nil) : nil
    defer { loginSession?.invalidateAndCancel() }
    var session = loginSession ?? requestSession
    if let relay = try relay(options, request) {
      let delegate = PinningDelegate()
      delegate.relayTLS = relay
      session = URLSession(configuration:try relay.configuration(),delegate:delegate,delegateQueue:nil)
    }
    defer { if options.relay != nil {session.invalidateAndCancel()} }
    let cachedFile = options.cacheKey.map { Self.cacheFile(for: $0, fileName: options.fileName) }
    if options.responseType == "file", let cachedFile, FileManager.default.fileExists(atPath: cachedFile.path) {
      return ["status": 200, "headers": [String: String](), "body": nil, "fileUri": cachedFile.absoluteString, "cached": true]
    }
    let data: Data
    let response: URLResponse
    var downloaded: URL?
    defer { if let downloaded { try? FileManager.default.removeItem(at: downloaded) } }
    do {
      if options.responseType == "file" && request.httpMethod == "GET" {
        let progress: ((Int64) -> Void)? = options.downloadId.map { id in
          { [weak self] received in self?.sendEvent("onFileProgress", ["id": id, "received": received]) }
        }
        let (file, reply) = try await FileDownload().download(request, session: session, progress: progress)
        downloaded = file
        response = reply
        data = (200..<300).contains((reply as? HTTPURLResponse)?.statusCode ?? 0) ? Data() : try Data(contentsOf: file)
      } else if let file = options.bodyFile {
        guard let fileURL = URL(string: file), fileURL.isFileURL else { throw TransportFailure("INVALID_BODY: bodyFile must be a file:// URI") }
        (data, response) = try await session.upload(for: request, fromFile: fileURL)
      } else {
        if let base64 = options.bodyBase64 {
          guard let body = Data(base64Encoded: base64) else { throw TransportFailure("INVALID_BODY: bodyBase64 is not valid base64") }
          request.httpBody = body
        } else if let text = options.body {
          request.httpBody = Data(text.utf8)
        }
        (data, response) = try await session.data(for: request)
      }
    } catch let failure as TransportFailure {
      throw failure
    } catch {
      if let actual = PinStore.shared.takeMismatch(key) { throw TransportFailure("PIN_MISMATCH: \(actual)") }
      let nsError = error as NSError
      throw TransportFailure("NETWORK: \(nsError.localizedDescription) (\(nsError.code))")
    }
    let http = response as? HTTPURLResponse
    var headers: [String: String] = [:]
    for (name, value) in http?.allHeaderFields ?? [:] {
      headers[String(describing: name).lowercased()] = String(describing: value)
    }
    let status = http?.statusCode ?? 0
    switch options.responseType {
    case "base64":
      return ["status": status, "headers": headers, "body": data.base64EncodedString(), "fileUri": nil]
    case "file":
      guard (200..<300).contains(status) else {
        return ["status": status, "headers": headers, "body": String(decoding: data, as: UTF8.self), "fileUri": nil]
      }
      let target = cachedFile ?? Self.downloadFile(named: options.fileName)
      try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
      if let downloaded {
        do { try FileManager.default.moveItem(at: downloaded, to: target) }
        catch let error as CocoaError where cachedFile != nil && error.code == .fileWriteFileExists { /* Concurrent immutable cache hit. */ }
      } else {
        try data.write(to: target, options: .atomic)
      }
      return ["status": status, "headers": headers, "body": nil, "fileUri": target.absoluteString]
    default:
      return ["status": status, "headers": headers, "body": String(decoding: data, as: UTF8.self), "fileUri": nil]
    }
  }

  private static func cacheDirectory() -> URL {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("baton-transport", isDirectory: true)
  }

  private static func safeName(_ name: String?) -> String {
    let cleaned = (name ?? "download").replacingOccurrences(of: "[/\\\\:\\u0000-\\u001f]", with: "_", options: .regularExpression)
    return cleaned.isEmpty ? "download" : String(cleaned.prefix(120))
  }

  /// Cached immutable content keeps the original extension so previews pick the right viewer.
  private static func cacheFile(for key: String, fileName: String?) -> URL {
    let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    let ext = (safeName(fileName) as NSString).pathExtension
    return cacheDirectory().appendingPathComponent("cache", isDirectory: true)
      .appendingPathComponent(ext.isEmpty ? digest : digest + "." + ext)
  }

  /// Downloads keep their real name (for the share sheet) inside a unique directory.
  private static func downloadFile(named name: String?) -> URL {
    cacheDirectory().appendingPathComponent("downloads", isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
      .appendingPathComponent(safeName(name))
  }
}


private enum FatalMarker {
  private static var file: URL?
  private static let lock = NSLock()
  private static let previous = NSGetUncaughtExceptionHandler()
  private static let install: Void = {
    _ = previous
    NSSetUncaughtExceptionHandler { exception in
      // Exception names are caller-controlled. Retain only known system categories.
      let category: String
      switch exception.name.rawValue {
      case "NSInvalidArgumentException": category = "NSInvalidArgumentException"
      case "NSRangeException": category = "NSRangeException"
      case "NSInternalInconsistencyException": category = "NSInternalInconsistencyException"
      case "NSGenericException": category = "NSGenericException"
      default: category = "NSException"
      }
      let frames = exception.callStackSymbols.prefix(10).map { line -> String in
        let fields = line.split(separator: " ")
        return fields.count > 3 ? String(decoding: fields[3].utf8.prefix(112), as: UTF8.self) : "unknown"
      }
      FatalMarker.write((["ios:" + category] + frames).joined(separator: " "))
      FatalMarker.previous?(exception)
    }
  }()

  static func arm(_ id: String) {
    _ = install
    lock.lock()
    defer { lock.unlock() }
    guard id.range(of: #"^[0-9]{13}-[a-z0-9]{1,16}$"#, options: .regularExpression) != nil else {
      file = nil
      return
    }
    file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
      .appendingPathComponent("baton-fatal-" + id)
  }

  static func write(_ reason: String) {
    guard lock.try() else { return }
    defer { lock.unlock() }
    guard let url = file else { return }
    // Limit encoded bytes even for a single grapheme with many combining marks.
    let bounded = String(decoding: reason.utf8.prefix(1500), as: UTF8.self)
    let safe = bounded.replacingOccurrences(of: #"[^a-zA-Z0-9_.$:+ -]"#, with: "_", options: .regularExpression)
    let data = Data(safe.utf8.prefix(1500))
    try? data.write(to: url, options: .withoutOverwriting)
  }
}

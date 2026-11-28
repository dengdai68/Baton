import CryptoKit
import Foundation
import Network
import Security

enum RelayTLSFailure: LocalizedError {
  case invalid, key, unavailable
  var errorDescription: String? {
    switch self {
    case .invalid: return "无效的配对地址"
    case .key: return "无法读取设备密钥，请重新配对"
    case .unavailable: return "Relay 连接需要 iOS 17 或更高版本"
    }
  }
}

// A self-signed client certificate wraps the non-exported P-256 Keychain key.
// Security.framework signs the X.509 TBSCertificate and verifies possession in TLS.
enum RelayDeviceKey {
  private static func tag(_ number: UInt8, _ content: Data) -> Data {
    let n = content.count
    let length: [UInt8] = n < 128 ? [UInt8(n)] : n < 256 ? [0x81,UInt8(n)] : [0x82,UInt8(n >> 8),UInt8(n & 255)]
    return Data([number] + length) + content
  }
  private static func sequence(_ fields: Data...) -> Data { tag(0x30,fields.reduce(Data(),+)) }
  static func identity(_ handle: String, create: Bool) throws -> SecIdentity {
    guard handle.range(of:"^[a-f0-9]{32}$",options:.regularExpression) != nil else { throw RelayTLSFailure.invalid }
    let label = "baton.relay." + handle
    let query: [String:Any] = [kSecClass as String:kSecClassIdentity,kSecAttrLabel as String:label,kSecReturnRef as String:true]
    var item: CFTypeRef?
    if SecItemCopyMatching(query as CFDictionary,&item) == errSecSuccess { return item as! SecIdentity }
    guard create else { throw RelayTLSFailure.key }
    let attrs: [String:Any] = [kSecAttrKeyType as String:kSecAttrKeyTypeECSECPrimeRandom,kSecAttrKeySizeInBits as String:256,
      kSecPrivateKeyAttrs as String:[kSecAttrIsPermanent as String:true,kSecAttrLabel as String:label,kSecAttrApplicationTag as String:Data(label.utf8),
        kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly] as [String:Any]]
    var failure: Unmanaged<CFError>?
    guard let key = SecKeyCreateRandomKey(attrs as CFDictionary,&failure) else {
      if let failure { throw failure.takeRetainedValue() as Error }
      throw RelayTLSFailure.key
    }
    guard let pub = SecKeyCopyPublicKey(key),
          let raw = SecKeyCopyExternalRepresentation(pub,nil) as Data? else { throw RelayTLSFailure.key }
    do {
      let sigAlg = sequence(tag(6,Data([0x2a,0x86,0x48,0xce,0x3d,4,3,2])))
      let name = sequence(tag(0x31,sequence(tag(6,Data([0x55,4,3])),tag(0x0c,Data(label.utf8)))))
      let validity = sequence(tag(0x18,Data("20200101000000Z".utf8)),tag(0x18,Data("20991231235959Z".utf8)))
      let spki = spkiPrefix + raw
      let tbs = sequence(tag(0xa0,tag(2,Data([2]))),tag(2,Data([1])),sigAlg,name,validity,name,spki)
      guard let signature = SecKeyCreateSignature(key,.ecdsaSignatureMessageX962SHA256,tbs as CFData,nil) as Data?,
            let cert = SecCertificateCreateWithData(nil,sequence(tbs,sigAlg,tag(3,Data([0])+signature)) as CFData) else { throw RelayTLSFailure.key }
      let add: [String:Any] = [kSecClass as String:kSecClassCertificate,kSecValueRef as String:cert,kSecAttrLabel as String:label]
      let stored = SecItemAdd(add as CFDictionary,nil)
      guard stored == errSecSuccess else {throw NSError(domain:NSOSStatusErrorDomain,code:Int(stored))}
      let found = SecItemCopyMatching(query as CFDictionary,&item)
      guard found == errSecSuccess else {throw NSError(domain:NSOSStatusErrorDomain,code:Int(found))}
      return item as! SecIdentity
    } catch { remove(handle); throw error }
  }
  fileprivate static let spkiPrefix = Data([0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,
    0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00])
  static func remove(_ handle: String) {
    let label = "baton.relay." + handle
    SecItemDelete([kSecClass:kSecClassCertificate,kSecAttrLabel:label] as CFDictionary)
    SecItemDelete([kSecClass:kSecClassKey,kSecAttrApplicationTag:Data(label.utf8)] as CFDictionary)
  }
}

final class RelayTLS {
  private var tunnel: RelayHTTPBridge?
  let origin: URL
  let routeHost: String
  let pin: String
  let identity: SecIdentity
  init(origin: String, url: URL, pin: String, key: String, create: Bool) throws {
    guard let relay = URL(string:origin), ["http", "https"].contains(relay.scheme ?? ""), relay.host != nil, relay.user == nil, relay.password == nil,
          let host = url.host, host.range(of:"^[a-f0-9]{32}\\.baton\\.invalid$",options:.regularExpression) != nil,
          url.scheme == "https", url.port == nil, pin.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil else { throw RelayTLSFailure.invalid }
    self.origin = relay; self.routeHost = host; self.pin = pin
    self.identity = try RelayDeviceKey.identity(key,create:create)
  }
  func configuration() throws -> URLSessionConfiguration {
    guard #available(iOS 17.0, macOS 14.0, *) else { throw RelayTLSFailure.unavailable }
    let config = URLSessionConfiguration.ephemeral
    let secure = origin.scheme == "https"
    let outer = secure ? NWProtocolTLS.Options() : nil
    if let outer { sec_protocol_options_set_min_tls_protocol_version(outer.securityProtocolOptions,.TLSv13) }
    guard let port = NWEndpoint.Port(rawValue:UInt16(exactly:origin.port ?? (secure ? 443 : 80)) ?? 0), port.rawValue > 0 else { throw RelayTLSFailure.invalid }
    let bridge = try RelayHTTPBridge(origin:origin, port:port, tls:outer, route:routeHost)
    tunnel = bridge
    let proxy = ProxyConfiguration(httpCONNECTProxy:.hostPort(host:"127.0.0.1",port:bridge.port),tlsOptions:nil)
    config.proxyConfigurations = [proxy]
    config.tlsMinimumSupportedProtocolVersion = .TLSv13
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    return config
  }

  func authenticate(_ challenge: URLAuthenticationChallenge, _ finish: (URLSession.AuthChallengeDisposition,URLCredential?) -> Void) {
    let space = challenge.protectionSpace
    guard space.host.lowercased() == routeHost && !space.isProxy() else { finish(.performDefaultHandling,nil); return }
    if space.authenticationMethod == NSURLAuthenticationMethodClientCertificate {
      finish(.useCredential,URLCredential(identity:identity,certificates:nil,persistence:.none)); return
    }
    guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust,
      let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
      let key = SecCertificateCopyKey(leaf), let raw = SecKeyCopyExternalRepresentation(key,nil) as Data?, raw.count == 65,
      SHA256.hash(data:RelayDeviceKey.spkiPrefix + raw).map({String(format:"%02x",$0)}).joined() == pin
    else { finish(.cancelAuthenticationChallenge,nil); return }
    finish(.useCredential,URLCredential(trust:trust))
  }
}

// URLSession authenticates the inner TLS connection through a local CONNECT proxy.
// Translate only this session's pinned route into an HTTP Upgrade for the reverse proxy.
private final class RelayHTTPBridge {
  private let queue = DispatchQueue(label:"com.baton.relay.bridge")
  private let listener: NWListener
  let port: NWEndpoint.Port
  init(origin: URL, port remotePort: NWEndpoint.Port, tls: NWProtocolTLS.Options?, route: String) throws {
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host:"127.0.0.1",port:.any)
    let listener = try NWListener(using:params)
    self.listener = listener
    let ready = DispatchSemaphore(value:0)
    listener.stateUpdateHandler = { state in
      switch state { case .ready, .failed: ready.signal(); default: break }
    }
    let queue = self.queue
    listener.newConnectionHandler = { local in
      let remote = NWConnection(host:.init(origin.host!),port:remotePort,using:NWParameters(tls:tls,tcp:NWProtocolTCP.Options()))
      let close = { local.cancel(); remote.cancel() }
      local.stateUpdateHandler = { state in if case .failed = state {close()} }
      remote.stateUpdateHandler = { state in if case .failed = state {close()} }
      local.start(queue:queue)
      let timeout = DispatchWorkItem(block:close)
      queue.asyncAfter(deadline:.now()+12,execute:timeout)
      Self.header(local) { header, pending in
        guard header?.components(separatedBy:"\r\n").first == "CONNECT \(route):443 HTTP/1.1" else {close();return}
        remote.start(queue:queue)
        let host = origin.host!.contains(":") && !origin.host!.hasPrefix("[") ? "[\(origin.host!)]" : origin.host!
        let request = "GET /tunnel/\(route):443 HTTP/1.1\r\nHost: \(host):\(remotePort.rawValue)\r\nConnection: Upgrade\r\nUpgrade: baton-tunnel\r\n\r\n"
        remote.send(content:Data(request.utf8),completion:.contentProcessed { error in
          guard error == nil else {close();return}
          Self.header(remote) { response, initial in
            guard response?.hasPrefix("HTTP/1.1 101 ") == true else {close();return}
            timeout.cancel()
            local.send(content:Data("HTTP/1.1 200 Connection Established\r\n\r\n".utf8)+initial,completion:.contentProcessed { error in
              if error == nil {Self.pipe(remote,to:local,close:close)} else {close()}
            })
            remote.send(content:pending,completion:.contentProcessed { error in
              if error == nil {Self.pipe(local,to:remote,close:close)} else {close()}
            })
          }
        })
      }
    }
    listener.start(queue:queue)
    guard ready.wait(timeout:.now()+4) == .success, let port = listener.port else {listener.cancel();throw RelayTLSFailure.invalid}
    self.port = port
  }
  deinit {listener.cancel()}
  private static func header(_ source:NWConnection, _ buffered:Data = Data(), done:@escaping(String?,Data)->Void) {
    source.receive(minimumIncompleteLength:1,maximumLength:8192) { data,_,ended,error in
      let bytes = buffered + (data ?? Data())
      if let end = bytes.range(of:Data("\r\n\r\n".utf8)), end.upperBound <= 8192 {
        done(String(data:bytes[..<end.lowerBound],encoding:.utf8),Data(bytes[end.upperBound...]));return
      }
      if error != nil || ended || bytes.count >= 8192 {done(nil,Data());return}
      header(source,bytes,done:done)
    }
  }
  private static func pipe(_ source:NWConnection,to target:NWConnection,close:@escaping()->Void) {
    source.receive(minimumIncompleteLength:1,maximumLength:65536) { data,_,ended,error in
      guard let data = data, error == nil else {close();return}
      target.send(content:data,completion:.contentProcessed { sendError in
        if ended || sendError != nil {close()} else {pipe(source,to:target,close:close)}
      })
    }
  }
}

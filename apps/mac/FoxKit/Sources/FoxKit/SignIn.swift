import Foundation

#if canImport(UIKit)
  import UIKit
#endif

/// What this app says about itself when it pairs.
package struct ClientIdentity: Equatable, Sendable {
  package let label, deviceType, os, userAgent: String

  package static func phone(name: String, model: String, tablet: Bool, system: String, app: String) -> Self {
    // Without a special right, the system gives the model instead of the name that the person chose.
    Self(label: name.isEmpty || name == model ? "Fox on " + model : name, deviceType: tablet ? "tablet" : "mobile",
      os: "iOS", userAgent: "Fox/\(app) (\(model); iOS \(system))")
  }

  package static func mac(name: String, system: String, app: String) -> Self {
    Self(label: "Fox on " + (name.isEmpty ? "a Mac" : name), deviceType: "desktop", os: "macOS", userAgent: "Fox/\(app) (Macintosh; macOS \(system))")
  }

  @MainActor package static var current: Self {
    let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    #if canImport(UIKit)
      let device = UIDevice.current
      return phone(name: device.name, model: device.model, tablet: device.userInterfaceIdiom == .pad,
        system: device.systemVersion, app: app)
    #else
      let system = ProcessInfo.processInfo.operatingSystemVersion
      return mac(name: Host.current().localizedName ?? "", system: "\(system.majorVersion).\(system.minorVersion)", app: app)
    #endif
  }
}

public enum FoxClientError: Error, Equatable {
  case invalidEndpoint, needsPairing
  case incompatibleServer(Int)
  case environmentChanged
  case disconnected
  case rejected(String)
  case projectFolder(reason: String, message: String, folder: String? = nil)
  case unknownRequest
  case invalidFrame, unsupportedEncoding
}

public enum FoxCredential: Sendable {
  case stored
  case bearer(String)
  case pairing(String)
  /// Supply the short-lived token issued by the desktop host, never its signing secret.
  case desktopBootstrap(@Sendable () async throws -> String)
}

struct Endpoint: Sendable {
  let base: URL
  let credential: FoxCredential

  init(link: URL) throws {
    guard var parts = URLComponents(url: link, resolvingAgainstBaseURL: false),
      parts.path.hasSuffix("/pair"), let fragment = parts.percentEncodedFragment,
      let token = URLComponents(string: "?" + fragment)?.queryItems?.first(where: {
        $0.name == "token"
      })?.value,
      !token.isEmpty
    else { throw FoxClientError.invalidEndpoint }
    parts.fragment = nil
    parts.query = nil
    parts.path.removeLast(5)
    guard let base = parts.url else { throw FoxClientError.invalidEndpoint }
    try self.init(base: base, credential: .pairing(token))
  }

  init(base: URL, credential: FoxCredential) throws {
    guard let host = base.host, !host.isEmpty, base.user == nil, base.password == nil,
      base.query == nil, base.fragment == nil, ["https", "http"].contains(base.scheme)
    else {
      throw FoxClientError.invalidEndpoint
    }
    if case .desktopBootstrap = credential, !["127.0.0.1", "localhost", "[::1]"].contains(host) {
      throw FoxClientError.invalidEndpoint
    }
    self.base = base
    self.credential = credential
  }
}

final class NoRedirect: NSObject, URLSessionTaskDelegate {
  private let uploadProgress: (@Sendable (Double) -> Void)?

  init(uploadProgress: (@Sendable (Double) -> Void)? = nil) {
    self.uploadProgress = uploadProgress
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
    totalBytesSent: Int64, totalBytesExpectedToSend: Int64
  ) {
    guard totalBytesExpectedToSend > 0 else { return }
    uploadProgress?(min(1, Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

extension WireDescriptor {
  func validate(expectedID: String?) throws {
    let version = orchestrationProtocolVersion ?? 1
    guard version == Wire.version else { throw FoxClientError.incompatibleServer(version) }
    guard expectedID == nil || expectedID == environmentId else {
      throw FoxClientError.environmentChanged
    }
  }
}

actor SignIn {
  private let endpoint: Endpoint
  nonisolated var base: URL { endpoint.base }
  private let session: URLSession
  private var grant: SessionGrant?
  private let store: (any SessionStore)?
  private var proof: ProofKey?
  private var consumed = false
  /// What was saved here before this code. It returns when the code does not lead to a connection.
  private var before: Data?
  private var replaced = false
  private var signedOut = false
  private var opened = false
  private var renewal: Task<SessionGrant, Error>?
  private let relay: Bool
  private var environment: String?
  private var deviceTelemetry: DeviceTelemetry?

  func setDeviceTelemetry(_ choice: DeviceTelemetry) { deviceTelemetry = choice }

  init(
    _ endpoint: Endpoint, expectedID: String?, store: (any SessionStore)? = nil,
    proof: ProofKey? = nil, relay: Bool = false
  ) {
    self.store = store
    self.proof = proof
    self.relay = relay
    self.endpoint = endpoint
    environment = expectedID
    let config = URLSessionConfiguration.ephemeral
    config.urlCredentialStorage = nil
    config.httpCookieStorage = nil
    config.urlCache = nil
    session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }
  deinit { session.invalidateAndCancel() }

  private func fetch<T: Decodable>(
    _ path: String, token: String? = nil, form: Data? = nil, json: Data? = nil,
    method: String? = nil, agent: String? = nil
  )
    async throws -> T
  {
    var req = URLRequest(url: endpoint.base.appending(path: path), timeoutInterval: 12)
    if let agent { req.setValue(agent, forHTTPHeaderField: "User-Agent") }
    if let token {
      req.httpMethod = method ?? (path == "api/auth/session" ? "GET" : "POST")
      req.setValue(
        (proof == nil ? "Bearer " : "DPoP ") + token, forHTTPHeaderField: "Authorization")
    }
    if let form {
      req.httpMethod = "POST"
      req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
      req.httpBody = form
    }
    if let json {
      req.httpBody = json
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    if let proof, token != nil || form != nil {
      req.setValue(
        try proof.sign(req.httpMethod ?? "GET", url: req.url!, token: token),
        forHTTPHeaderField: "DPoP")
    }
    let (data, response) = try await session.data(for: req)
    switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
    case 200..<300: return try JSONDecoder().decode(T.self, from: data)
    case 401: throw FoxClientError.needsPairing
    case 400 where form != nil, 403 where form != nil: throw FoxClientError.needsPairing
    case 403: throw FoxClientError.rejected("Permission")
    case 300..<400, 404: throw FoxClientError.invalidEndpoint
    default: throw FoxClientError.disconnected
    }
  }

  private func exchange(_ value: String, renew: Bool = false) async throws -> SessionGrant {
    let client = await ClientIdentity.current
    var form = URLComponents()
    form.queryItems = [
      .init(name: "grant_type", value: Wire.grant), .init(name: "subject_token", value: value),
      .init(name: "subject_token_type", value: renew ? Wire.access : Wire.bootstrap),
      .init(name: "requested_token_type", value: Wire.access),
      .init(name: "client_label", value: client.label), .init(name: "client_device_type", value: client.deviceType),
      .init(name: "client_os", value: client.os),
    ]
    let body = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    let result: WireToken = try await fetch("oauth/token", form: body?.data(using: .utf8), agent: client.userAgent)
    guard result.token_type == (proof == nil ? "Bearer" : "DPoP"), result.expires_in > 0 else {
      throw FoxClientError.needsPairing
    }
    let saved = SessionGrant(
      token: result.access_token, expires: Date().addingTimeInterval(result.expires_in),
      signingKey: proof?.key.rawRepresentation, renewable: proof != nil && !relay)
    guard let environment, !signedOut else { throw FoxClientError.needsPairing }
    grant = saved
    if case .desktopBootstrap = endpoint.credential { return saved }
    if case .pairing = endpoint.credential, !renew, !replaced {
      before = try await store?.load(base: endpoint.base, environmentID: environment)
      replaced = true
    }
    try await store?.save(
      JSONEncoder().encode(saved), base: endpoint.base, environmentID: environment)
    if signedOut {
      try await forget()
      throw FoxClientError.needsPairing
    }
    return saved
  }
  /// A code that was refused takes nothing away from the sign-in that was here before.
  private func takeBack() async throws {
    signedOut = true
    grant = nil
    if replaced, let environment { try await store?.save(before, base: endpoint.base, environmentID: environment) }
  }
  func forget() async throws {
    signedOut = true
    grant = nil
    renewal?.cancel()
    if let environment {
      try await store?.save(nil, base: endpoint.base, environmentID: environment)
    }
  }
  #if os(macOS) && !FOX_STORE
    func desktopActivity(_ method: String, handoff: UUID? = nil) async throws -> Bool {
      try await renewIfNeeded()
      let grant = try await credential()
      let url = endpoint.base.appending(path: "api/desktop/activity")
      var request = URLRequest(url: url, timeoutInterval: 2)
      request.httpMethod = method
      request.setValue((proof == nil ? "Bearer " : "DPoP ") + grant.token,
        forHTTPHeaderField: "Authorization")
      if let proof {
        request.setValue(try proof.sign(method, url: url, token: grant.token), forHTTPHeaderField: "DPoP")
      }
      if let handoff { request.setValue(handoff.uuidString, forHTTPHeaderField: "x-t3-desktop-handoff") }
      let (data, response) = try await session.data(for: request)
      let status = (response as? HTTPURLResponse)?.statusCode
      if method == "GET", status == 200 {
        struct Activity: Decodable { let working: Bool }
        return try !JSONDecoder().decode(Activity.self, from: data).working
      }
      return status == 204
    }
  #endif

  struct PhoneCredential: Decodable, Sendable { let id, credential: String; let expiresAt: String? }

  var canPairDirectly: Bool { opened && !signedOut && proof != nil && grant != nil }

  func pairDirectly(at base: URL, environmentID: String, store: any SessionStore) async throws {
    guard environment == environmentID, canPairDirectly, let proof else { throw FoxClientError.needsPairing }
    try await renewIfNeeded()
    let current = try await credential()
    let issued: PhoneCredential = try await fetch("api/auth/pairing-token", token: current.token,
      json: JSONEncoder().encode(["bindToSessionKey": true]))
    do {
      let next = SignIn(try Endpoint(base: base, credential: .pairing(issued.credential)),
        expectedID: environmentID, store: store, proof: proof)
      do {
        let (socket, _) = try await next.open()
        defer { socket.cancel() }
        guard await socket.answers(), !signedOut else { throw FoxClientError.disconnected }
        try Task.checkCancellation()
      } catch {
        try? await next.takeBack()
        throw error
      }
    } catch {
      try? await revokePhoneCredential(issued.id)
      throw error
    }
  }

  func pairingToken() async throws -> String {
    struct Pair: Decodable { let credential: String }
    guard let grant else { throw FoxClientError.disconnected }
    let response: Pair = try await fetch(
      "api/auth/pairing-token", token: grant.token, json: Data("{}".utf8))
    return response.credential
  }

  func phoneCredential(scopes: [String]? = nil) async throws -> PhoneCredential {
    guard let grant else { throw FoxClientError.disconnected }
    let identity: Session = try await fetch("api/auth/session", token: grant.token)
    guard identity.authenticated else { throw FoxClientError.needsPairing }
    let input = PhoneCredentialInput(permissions: Set(identity.permissions ?? identity.scopes ?? []), only: scopes)
    return try await fetch(
      "api/auth/pairing-token", token: grant.token, json: JSONEncoder().encode(input))
  }

  func revokePhoneCredential(_ id: String) async throws {
    struct Revoked: Decodable { let revoked: Bool }
    guard let grant else { throw FoxClientError.disconnected }
    let _: Revoked = try await fetch(
      "api/auth/pairing-links/revoke", token: grant.token, json: JSONEncoder().encode(["id": id]))
  }
  func revoke(_ id: String) async throws {
    struct Revoked: Decodable { let revoked: Bool }
    guard let grant else { throw FoxClientError.disconnected }
    let result: Revoked = try await fetch(
      "api/auth/clients/revoke", token: grant.token, json: JSONEncoder().encode(["sessionId": id]))
    guard result.revoked else { throw FoxClientError.rejected("Session") }
  }
  func revokeDevice(_ key: String) async throws {
    struct Revoked: Decodable { let revoked: Bool }
    guard let grant else { throw FoxClientError.disconnected }
    let result: Revoked = try await fetch(
      "api/auth/connect-devices/revoke", token: grant.token, json: JSONEncoder().encode(["proofKeyThumbprint": key]))
    guard result.revoked else { throw FoxClientError.rejected("Device") }
  }
  func refresh() async throws -> SessionGrant {
    if let renewal { return try await renewal.value }
    guard let grant, !signedOut else { throw FoxClientError.needsPairing }
    let task = Task {
      if case .desktopBootstrap(let issue) = endpoint.credential {
        return try await exchange(issue())
      }
      guard grant.renewable else { throw FoxClientError.needsPairing }
      return try await exchange(grant.token, renew: true)
    }
    renewal = task
    defer { renewal = nil }
    return try await task.value
  }
  func renewIfNeeded() async throws {
    if let grant, grant.expires.timeIntervalSinceNow < 60, grant.renewable {
      _ = try await refresh()
    }
  }

  func chatPullRequestDiff(_ body: Data) async throws -> ChatPullRequestDiff {
    try await renewIfNeeded()
    let saved = try await credential()
    return try await fetch("api/pull-requests/diff", token: saved.token, json: body)
  }

  func voiceModels(action: VoiceModelAction?, id: String?) async throws -> VoiceModelCatalog {
    try await renewIfNeeded()
    let saved = try await credential()
    if let action, let id {
      return try await fetch("api/voice/models/" + action.rawValue, token: saved.token,
        json: JSONEncoder().encode(["modelId": id]))
    }
    return try await fetch("api/voice/models", token: saved.token, method: "GET")
  }
  private func credential() async throws -> SessionGrant {
    guard !signedOut, let environment else { throw FoxClientError.needsPairing }
    if let grant { return grant }
    switch endpoint.credential {
    case .stored:
      guard let data = try await store?.load(base: endpoint.base, environmentID: environment),
        let saved = try? JSONDecoder().decode(SessionGrant.self, from: data)
      else { throw FoxClientError.needsPairing }
      proof = try saved.signingKey.map(ProofKey.init)
      grant = saved
      return saved
    case .bearer(let value):
      let saved = SessionGrant(
        token: value, expires: .distantFuture, signingKey: nil, renewable: false)
      grant = saved
      return saved
    case .desktopBootstrap(let issue): return try await exchange(issue())
    case .pairing(let token):
      guard !consumed else { throw FoxClientError.needsPairing }
      consumed = true
      if proof == nil { proof = ProofKey() }
      return try await exchange(token)
    }
  }

  private struct Session: Decodable {
    let authenticated: Bool
    let permissions, scopes: [String]?
    let sessionId: String?
  }
  private func authorize(_ token: String) async throws -> (Session, WireTicket) {
    let identity: Session = try await fetch("api/auth/session", token: token)
    guard identity.authenticated else { throw FoxClientError.needsPairing }
    return (identity, try await fetch("api/auth/websocket-ticket/rpc", token: token))
  }
  /// Whether this computer answers here. Sends nothing but the question.
  func answers() async -> Bool {
    let descriptor: WireDescriptor? = try? await fetch(".well-known/t3/environment")
    return descriptor.map { environment == nil || $0.environmentId == environment } == true
  }
  func open() async throws -> (URLSessionWebSocketTask, ServerInfo) {
    let descriptor: WireDescriptor = try await fetch(".well-known/t3/environment")
    try descriptor.validate(expectedID: environment)
    environment = descriptor.environmentId
    let identity: Session
    let ticket: WireTicket
    do {
      let saved = try await credential()
      if saved.expires.timeIntervalSinceNow < 60 && saved.renewable {
        (identity, ticket) = try await authorize(refresh().token)
      } else {
        do { (identity, ticket) = try await authorize(saved.token) } catch FoxClientError
          .needsPairing
        { (identity, ticket) = try await authorize(refresh().token) }
      }
    } catch FoxClientError.needsPairing {
      if case .pairing = endpoint.credential, !opened { try? await takeBack() } else { try? await forget() }
      throw FoxClientError.needsPairing
    }
    opened = true
    var url = URLComponents(
      url: endpoint.base.appending(path: "ws"), resolvingAgainstBaseURL: false)
    url?.scheme = endpoint.base.scheme == "https" ? "wss" : "ws"
    url?.queryItems = [
      .init(name: Wire.protocolKey, value: String(Wire.version)),
      .init(name: "wsTicket", value: ticket.ticket),
    ]
    if let proof {
      let signature = try proof.sign(
        "GET", url: endpoint.base.appending(path: "ws"), token: ticket.ticket)
      url?.queryItems?.append(.init(name: "dpop", value: signature))
    }
    url?.queryItems?.append(contentsOf: deviceTelemetry?.connectionParameters ?? [])
    guard let target = url?.url else { throw FoxClientError.invalidEndpoint }
    let socket = session.webSocketTask(with: target)
    socket.maximumMessageSize = 64 * 1024 * 1024
    socket.resume()
    return (
      socket,
      ServerInfo(
        name: descriptor.label, version: descriptor.serverVersion,
        environmentID: descriptor.environmentId, protocolVersion: Wire.version,
        permissions: Set(identity.permissions ?? identity.scopes ?? []),
        sessionID: identity.sessionId,
        pagedSettledChats: descriptor.capabilities?.shellOlderSettled == true
          && descriptor.capabilities?.shellThreadFamilies == true,
        commandOutputStreaming: descriptor.capabilities?.commandOutputStreaming == true,
        activityLines: descriptor.capabilities?.activityLines == true,
        requiredWorktreeBootstrap: descriptor.capabilities?.requiredWorktreeBootstrap == true,
        plans: descriptor.capabilities?.plans == true)
    )
  }

  func deviceMedia(hubPath: String) async throws -> DeviceMedia {
    let ticket = try await mediaTicket()
    return try DeviceMedia(base: endpoint.base, hubPath: hubPath, ticket: ticket.ticket)
  }

  func deviceScreenshot(hubPath: String, platform: String, host: String, device: String) async throws -> Data {
    let media = try await deviceMedia(hubPath: hubPath)
    let request = try media.screenshot(platform: platform, host: host, device: device)
    let (bytes, response) = try await session.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200,
      bytes.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    else { throw FoxClientError.invalidFrame }
    return bytes
  }

  private func mediaTicket() async throws -> WireTicket {
    try await renewIfNeeded()
    let saved = try await credential()
    do {
      return try await fetch("api/auth/websocket-ticket/media", token: saved.token)
    } catch FoxClientError.invalidEndpoint {
      return try await fetch("api/auth/websocket-ticket", token: saved.token)
    }
  }

  #if os(macOS) && !FOX_STORE
  func openPreviewTunnel(port: UInt16) async throws -> URLSessionWebSocketTask {
    let ticket = try await mediaTicket()
    var target = URLComponents(url: endpoint.base.appending(path: "api/preview/tunnel"),
      resolvingAgainstBaseURL: false)
    target?.scheme = endpoint.base.scheme == "https" ? "wss" : "ws"
    target?.queryItems = [
      URLQueryItem(name: "port", value: String(port)),
      URLQueryItem(name: "wsTicket", value: ticket.ticket),
    ]
    guard let url = target?.url else { throw FoxClientError.invalidEndpoint }
    let socket = session.webSocketTask(with: URLRequest(url: url, timeoutInterval: 12))
    socket.maximumMessageSize = 1024 * 1024
    socket.resume()
    return socket
  }
  #endif
}

extension FoxClientError: LocalizedError {
  /// These name the request that failed. They are no reason for a person.
  private static let requestNames: Set = ["RPC", "Attachment transfer", "Decision", "File transfer", "Fox Connect sign-in",
    "Git action", "Permission", "Push", "Queue", "Refresh older chats", "Relay", "Request", "Session", "Terminal",
    "Terminal startup"]

  public var errorDescription: String? {
    switch self {
    case .invalidEndpoint: "Check the server address and pairing link."
    case .needsPairing: "Pair with this server again."
    case .incompatibleServer(let v): "This server uses unsupported protocol version \(v)."
    case .environmentChanged: "A different server answered at this address."
    case .disconnected: "The connection was lost. Check the result before trying again."
    case .rejected(let words) where !words.isEmpty && !Self.requestNames.contains(words): words
    case .rejected: "The server refused this action. Open the chat again and retry. If it is refused again, check the access of this device in Settings > Sharing & access."
    case .projectFolder(_, let message, _): message
    case .unknownRequest: "This server does not offer this function. Update Fox on that computer."
    case .invalidFrame: "The server sent a response Fox could not read."
    case .unsupportedEncoding: "Terminal input must be UTF-8."
    }
  }
}

extension SignIn {
  func download(_ path: String, to file: URL, progress: @Sendable (FileFetchProgress) -> Void) async throws {
    guard path.hasPrefix("/api/assets/"), !path.contains("\\"), !path.contains(".."),
      let url = URL(string: path, relativeTo: endpoint.base)?.absoluteURL,
      url.host == endpoint.base.host, url.path.hasPrefix("/api/assets/")
    else { throw FoxClientError.invalidEndpoint }
    try await session.save(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60),
      to: file, progress: progress)
  }

  func transfer(_ path: String, bytes: Data?, mime: String?,
    uploadProgress: (@Sendable (Double) -> Void)? = nil
  ) async throws -> Data {
    let prefix = bytes == nil ? "/api/assets/" : "/api/attachments/upload/"
    guard path.hasPrefix(prefix), !path.contains("\\"), !path.contains(".."),
      let url = URL(string: path, relativeTo: endpoint.base)?.absoluteURL,
      url.host == endpoint.base.host, url.path.hasPrefix(prefix)
    else { throw FoxClientError.invalidEndpoint }
    var request = URLRequest(
      url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
    if let bytes {
      request.httpMethod = "POST"
      request.setValue(mime, forHTTPHeaderField: "Content-Type")
      request.httpBody = bytes
    }
    let delegate = uploadProgress.map { NoRedirect(uploadProgress: $0) }
    let (stream, response) = try await session.bytes(for: request, delegate: delegate)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
      response.expectedContentLength <= 52_428_800
    else { throw FoxClientError.rejected("Attachment transfer") }
    var result = Data()
    for try await byte in stream {
      guard result.count < 52_428_800 else { throw FoxClientError.invalidFrame }
      result.append(byte)
    }
    return result
  }
}


struct PhoneCredentialInput: Encodable {
  let scopes: [String]

  init(permissions: Set<String>, only wanted: [String]? = nil) {
    scopes = [
      "orchestration:read", "orchestration:operate", "settings:write", "providers:manage",
      "environment:maintain", "preview:operate", "diagnostics:read", "terminal:read",
      "terminal:operate", "source-control:write", "filesystem:read", "filesystem:write",
      "relay:read", "access:read", "access:write", "relay:write",
    ].filter { permissions.contains($0) && wanted?.contains($0) != false }
  }
}

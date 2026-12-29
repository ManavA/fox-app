import Foundation

public enum FoxClientError: Error, Equatable {
  case invalidEndpoint, needsPairing
  case incompatibleServer(Int)
  case environmentChanged
  case disconnected
  case rejected(String)
  case invalidFrame, unsupportedEncoding
}

public enum FoxCredential: Sendable {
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
  private let session: URLSession
  private var bearer: String?
  private var environment: String?

  init(_ endpoint: Endpoint, expectedID: String?) {
    self.endpoint = endpoint
    environment = expectedID
    let config = URLSessionConfiguration.ephemeral
    config.urlCredentialStorage = nil
    config.httpCookieStorage = nil
    config.urlCache = nil
    session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }
  deinit { session.invalidateAndCancel() }

  private func fetch<T: Decodable>(_ path: String, token: String? = nil, form: Data? = nil)
    async throws -> T
  {
    var req = URLRequest(url: endpoint.base.appending(path: path), timeoutInterval: 12)
    if let token {
      req.httpMethod = path == "api/auth/session" ? "GET" : "POST"
      req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    }
    if let form {
      req.httpMethod = path == "api/auth/session" ? "GET" : "POST"
      req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
      req.httpBody = form
    }
    let (data, response) = try await session.data(for: req)
    switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
    case 200..<300: return try JSONDecoder().decode(T.self, from: data)
    case 400, 401, 403: throw FoxClientError.needsPairing
    case 300..<400, 404: throw FoxClientError.invalidEndpoint
    default: throw FoxClientError.disconnected
    }
  }

  private func accessToken() async throws -> String {
    if let bearer { return bearer }
    let value: String
    switch endpoint.credential {
    case .bearer(let token): return token
    case .pairing(let token): value = token
    case .desktopBootstrap(let issue): value = try await issue()
    }
    var form = URLComponents()
    form.queryItems = [
      .init(name: "grant_type", value: Wire.grant), .init(name: "subject_token", value: value),
      .init(name: "subject_token_type", value: Wire.bootstrap),
      .init(name: "requested_token_type", value: Wire.access),
      .init(name: "client_label", value: "Fox Native"),
    ]
    let body = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    let result: WireToken = try await fetch("oauth/token", form: body?.data(using: .utf8))
    guard result.token_type == "Bearer" else { throw FoxClientError.needsPairing }
    bearer = result.access_token
    return result.access_token
  }

  func open() async throws -> (URLSessionWebSocketTask, ServerInfo) {
    let descriptor: WireDescriptor = try await fetch(".well-known/t3/environment")
    try descriptor.validate(expectedID: environment)
    environment = descriptor.environmentId
    struct Session: Decodable {
      let authenticated: Bool
      let permissions, scopes: [String]?
    }
    let identity: Session = try await fetch("api/auth/session", token: accessToken())
    guard identity.authenticated else { throw FoxClientError.needsPairing }
    let ticket: WireTicket
    do {
      ticket = try await fetch("api/auth/websocket-ticket/rpc", token: accessToken())
    } catch FoxClientError.needsPairing {
      guard case .desktopBootstrap = endpoint.credential, bearer != nil else {
        throw FoxClientError.needsPairing
      }
      bearer = nil
      ticket = try await fetch("api/auth/websocket-ticket/rpc", token: accessToken())
    }
    var url = URLComponents(
      url: endpoint.base.appending(path: "ws"), resolvingAgainstBaseURL: false)
    url?.scheme = endpoint.base.scheme == "https" ? "wss" : "ws"
    url?.queryItems = [
      .init(name: Wire.protocolKey, value: String(Wire.version)),
      .init(name: "wsTicket", value: ticket.ticket),
    ]
    guard let target = url?.url else { throw FoxClientError.invalidEndpoint }
    let socket = session.webSocketTask(with: target)
    socket.maximumMessageSize = 64 * 1024 * 1024
    socket.resume()
    return (
      socket,
      ServerInfo(
        name: descriptor.label, version: descriptor.serverVersion,
        environmentID: descriptor.environmentId, protocolVersion: Wire.version,
        permissions: Set(identity.permissions ?? identity.scopes ?? []))
    )
  }
}

extension FoxClientError: LocalizedError {
  public var errorDescription: String? {
    switch self {
    case .invalidEndpoint: "Check the server address and pairing link."
    case .needsPairing: "Pair with this server again."
    case .incompatibleServer(let v): "This server uses unsupported protocol version \(v)."
    case .environmentChanged: "A different server answered at this address."
    case .disconnected: "The connection was lost. Check the result before trying again."
    case .rejected: "The server declined the request. Check your permissions and the chat status."
    case .invalidFrame: "The server sent a response Fox could not read."
    case .unsupportedEncoding: "Terminal input must be UTF-8."
    }
  }
}

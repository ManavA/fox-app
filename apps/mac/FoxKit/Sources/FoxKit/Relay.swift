import Foundation

/// Use the same proof key when reconnecting a trusted device.
public struct RelayClient: Sendable {
  let issuer: URL
  let proof: ProofKey
  public var deviceKey: Data { proof.key.rawRepresentation }
  public init(issuer: URL, deviceKey: Data? = nil) throws {
    guard issuer.scheme == "https", issuer.host != nil, issuer.user == nil, issuer.password == nil,
      issuer.fragment == nil, issuer.query == nil, issuer.path.isEmpty || issuer.path == "/"
    else { throw FoxClientError.invalidEndpoint }
    self.issuer = issuer
    proof = try deviceKey.map(ProofKey.init) ?? ProofKey()
  }
  public func connect(
    environmentID: String, identityToken: String, model: FoxModel, store: (any SessionStore)? = nil
  ) async throws -> RemoteServer {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let endpoint = try await resolve(environmentID, identityToken) { request in
      let (data, response) = try await session.data(for: request)
      switch (response as? HTTPURLResponse)?.statusCode {
      case 200: return data
      case 401, 403: throw FoxClientError.needsPairing
      case 400, 404: throw FoxClientError.rejected("Relay")
      default: throw FoxClientError.disconnected
      }
    }
    return RemoteServer(
      link: Link(
        auth: SignIn(endpoint, expectedID: environmentID, store: store, proof: proof, relay: true),
        model: model), expectedID: environmentID)
  }
  func resolve(_ environmentID: String, _ identity: String, post: (URLRequest) async throws -> Data)
    async throws -> Endpoint
  {
    guard !environmentID.isEmpty,
      environmentID.utf8.allSatisfy({
        ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || $0 == 45
          || $0 == 95
      })
    else { throw FoxClientError.invalidEndpoint }
    func request(_ path: String, _ token: String? = nil) throws -> URLRequest {
      let url = issuer.appending(path: path)
      var request = URLRequest(url: url, timeoutInterval: 15)
      request.httpMethod = "POST"
      request.setValue(try proof.sign("POST", url: url, token: token), forHTTPHeaderField: "DPoP")
      if let token { request.setValue("DPoP " + token, forHTTPHeaderField: "Authorization") }
      return request
    }
    let resource =
      issuer.absoluteString.hasSuffix("/")
      ? String(issuer.absoluteString.dropLast()) : issuer.absoluteString
    var form = URLComponents()
    form.queryItems = [
      .init(name: "grant_type", value: Wire.grant), .init(name: "subject_token", value: identity),
      .init(name: "subject_token_type", value: "urn:ietf:params:oauth:token-type:jwt"),
      .init(name: "requested_token_type", value: Wire.access),
      .init(name: "resource", value: resource),
      .init(name: "scope", value: "environment:connect"), .init(name: "client_id", value: "t3-web"),
    ]
    var exchange = try request("v1/client/dpop-token")
    exchange.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    exchange.httpBody = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B").data(
      using: .utf8)
    struct Access: Decodable {
      let accessToken, tokenType, scope: String
      enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case tokenType = "token_type"
        case scope
      }
    }
    let decoder = JSONDecoder()
    let token = try decoder.decode(Access.self, from: await post(exchange))
    guard token.tokenType == "DPoP", token.scope == "environment:connect" else {
      throw FoxClientError.needsPairing
    }
    var connect = try request("v1/environments/" + environmentID + "/connect", token.accessToken)
    connect.setValue("application/json", forHTTPHeaderField: "Content-Type")
    connect.httpBody = try JSONEncoder().encode(["clientKeyThumbprint": proof.thumbprint()])
    struct Route: Decodable {
      struct Target: Decodable { let httpBaseUrl, wsBaseUrl: URL }
      let environmentId, credential: String
      let endpoint: Target
    }
    let route = try decoder.decode(Route.self, from: await post(connect))
    guard route.environmentId == environmentID else { throw FoxClientError.environmentChanged }
    let base = route.endpoint.httpBaseUrl
    var ws = URLComponents(url: base.appending(path: "ws"), resolvingAgainstBaseURL: false)
    ws?.scheme = "wss"
    guard base.scheme == "https", ws?.url == route.endpoint.wsBaseUrl, !route.credential.isEmpty
    else { throw FoxClientError.invalidEndpoint }
    return try Endpoint(base: base, credential: .pairing(route.credential))
  }
}

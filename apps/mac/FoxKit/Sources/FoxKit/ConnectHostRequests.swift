import CryptoKit
import Foundation

package struct ConnectHostRequest: Decodable, Equatable, Sendable {
  package struct Reported: Decodable, Equatable, Sendable {
    package let hostName, platform, arch, version: String
  }
  package struct Observed: Decodable, Equatable, Sendable {
    package let city, country, asOrganization: String?
  }

  package let requestId, status, environmentPublicKey, hostKeyThumbprint, expiresAt: String
  package let reported: Reported
  package let observed: Observed?

  package var code: String? {
    let body = environmentPublicKey.replacingOccurrences(of: "\\n", with: "\n")
      .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
      .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
      .filter { !$0.isWhitespace }
    guard let der = Data(base64Encoded: body), !der.isEmpty,
      Data(SHA256.hash(data: der)).url64 == hostKeyThumbprint
    else { return nil }
    let input = Data("t3-host-request-code-v1:\(requestId):\(hostKeyThumbprint)".utf8)
    let bits = SHA256.hash(data: input).prefix(5).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    let code = stride(from: 35, through: 0, by: -5).map { alphabet[Int((bits >> $0) & 31)] }
    return String(code.prefix(4)) + "-" + String(code.suffix(4))
  }

  package func pending(at date: Date) -> Bool {
    guard status == "pending" else { return false }
    let full = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    guard let expiration = (try? Date(expiresAt, strategy: full)) ?? (try? Date(expiresAt, strategy: .iso8601))
    else { return false }
    return expiration > date
  }
}

package struct ConnectAccountConfiguration: Sendable {
  let auth: URL
  let relay: URL
  let clientID: String

  package init?(publishableKey: String, clientID: String, relayURL: String) {
    guard publishableKey.hasPrefix("pk_live_") || publishableKey.hasPrefix("pk_test_"),
      !clientID.isEmpty,
      let relay = URL(string: relayURL), Self.secure(relay)
    else { return nil }
    var encoded = String(publishableKey.dropFirst(8)).replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
    guard let data = Data(base64Encoded: encoded), let endpoint = String(data: data, encoding: .utf8),
      endpoint.last == "$", let auth = URL(string: "https://" + endpoint.dropLast()),
      Self.secure(auth), auth.path.isEmpty
    else { return nil }
    self.auth = auth
    self.relay = relay
    self.clientID = clientID
  }

  static func secure(_ url: URL) -> Bool {
    url.scheme == "https" && url.host != nil && url.user == nil && url.password == nil
      && url.query == nil && url.fragment == nil
  }
}

package protocol ConnectHostRequestService: Sendable {
  func list() async throws -> [ConnectHostRequest]
  func decide(_ request: ConnectHostRequest, approve: Bool) async throws
}

package actor ConnectAccount: ConnectHostRequestService {
  package struct DevicePrompt: Decodable, Sendable {
    let device_code: String
    package let user_code: String
    package let verification_uri: URL
    let expires_in: Int
    let interval: Int?
  }

  private struct Token: Decodable {
    let access_token: String
    let refresh_token: String?
    let expires_in: Int
  }

  private struct OAuthFailure: Decodable { let error: String }
  private struct Requests: Decodable { let requests: [ConnectHostRequest] }
  private let config: ConnectAccountConfiguration
  private let client: URLSession
  private var token: Token?
  private var expires = Date.distantPast
  private var generation = 0

  package init(_ config: ConnectAccountConfiguration) {
    self.config = config
    let settings = URLSessionConfiguration.ephemeral
    settings.timeoutIntervalForRequest = 10
    settings.httpCookieStorage = nil
    settings.urlCredentialStorage = nil
    settings.urlCache = nil
    client = URLSession(configuration: settings, delegate: NoRedirect(), delegateQueue: nil)
  }

  deinit { client.invalidateAndCancel() }

  package func authorizationPrompt() async throws -> DevicePrompt {
    let (data, status) = try await form("oauth/device_authorization",
      ["client_id": config.clientID, "scope": "openid profile email offline_access"])
    guard (200..<300).contains(status) else { throw FoxClientError.rejected("Fox Connect sign-in") }
    let prompt = try JSONDecoder().decode(DevicePrompt.self, from: data)
    guard prompt.verification_uri.scheme == "https", prompt.verification_uri.user == nil,
      prompt.verification_uri.password == nil, prompt.verification_uri.host != nil,
      (1...3600).contains(prompt.expires_in)
    else { throw FoxClientError.invalidEndpoint }
    return prompt
  }

  package func signIn(_ prompt: DevicePrompt) async throws {
    let expiration = Date().addingTimeInterval(TimeInterval(prompt.expires_in))
    var interval = max(5, min(60, prompt.interval ?? 5))
    let attempt = generation
    while Date() < expiration && attempt == generation {
      try await Task.sleep(for: .seconds(interval))
      guard Date() < expiration, attempt == generation else { break }
      let (data, status) = try await form("oauth/token", ["client_id": config.clientID,
        "device_code": prompt.device_code, "grant_type": "urn:ietf:params:oauth:grant-type:device_code"])
      try Task.checkCancellation()
      if (200..<300).contains(status), attempt == generation {
        setToken(try JSONDecoder().decode(Token.self, from: data))
        return
      }
      if status >= 500 || status == 429 {
        interval = min(120, interval + 5)
        continue
      }
      switch (try? JSONDecoder().decode(OAuthFailure.self, from: data))?.error {
      case "authorization_pending": continue
      case "slow_down": interval = min(120, interval + 5)
      default: throw FoxClientError.rejected("Fox Connect sign-in")
      }
    }
    throw FoxClientError.rejected("The Fox Connect code expired")
  }

  package func signOut() {
    generation += 1
    token = nil
    expires = .distantPast
  }

  package func list() async throws -> [ConnectHostRequest] {
    let data = try await askRelay("v1/client/host-requests")
    return try JSONDecoder().decode(Requests.self, from: data).requests
  }

  package func decide(_ request: ConnectHostRequest, approve: Bool) async throws {
    guard request.pending(at: .now), request.requestId.range(of: #"^hr_[A-Za-z0-9_-]{16,64}$"#, options: .regularExpression) != nil,
      !approve || request.code != nil else { throw FoxClientError.rejected("Fox Connect request is no longer valid") }
    let body = approve ? try JSONEncoder().encode(["hostKeyThumbprint": request.hostKeyThumbprint]) : nil
    let path = "v1/client/host-requests/" + request.requestId + (approve ? "/approve" : "/reject")
    _ = try await askRelay(path, method: "POST", body: body)
  }

  private func askRelay(_ path: String, method: String = "GET", body: Data? = nil) async throws -> Data {
    let attempt = generation
    guard let previousToken = token else { throw FoxClientError.needsPairing }
    if Date() >= expires.addingTimeInterval(-30) {
      guard let refresh = previousToken.refresh_token else { throw FoxClientError.needsPairing }
      let (data, status) = try await form("oauth/token", ["client_id": config.clientID,
        "grant_type": "refresh_token", "refresh_token": refresh])
      guard attempt == generation else { throw FoxClientError.needsPairing }
      guard (200..<300).contains(status) else {
        if status == 400 || status == 401 { signOut(); throw FoxClientError.needsPairing }
        throw FoxClientError.rejected("Could not refresh Fox Connect sign-in")
      }
      let renewed = try JSONDecoder().decode(Token.self, from: data)
      setToken(Token(access_token: renewed.access_token, refresh_token: renewed.refresh_token ?? refresh,
        expires_in: renewed.expires_in))
    }
    guard let token else { throw FoxClientError.needsPairing }
    var request = URLRequest(url: config.relay.appending(path: path))
    request.httpMethod = method
    request.setValue("Bearer " + token.access_token, forHTTPHeaderField: "Authorization")
    request.httpBody = body
    if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
    let (data, response) = try await client.data(for: request)
    guard attempt == generation else { throw FoxClientError.needsPairing }
    guard let status = (response as? HTTPURLResponse)?.statusCode else { throw FoxClientError.invalidFrame }
    if status == 401 { throw FoxClientError.needsPairing }
    guard (200..<300).contains(status) else { throw FoxClientError.rejected("Fox Connect could not complete the request") }
    return data
  }

  private func form(_ path: String, _ fields: [String: String]) async throws -> (Data, Int) {
    var form = URLComponents()
    form.queryItems = fields.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
    var request = URLRequest(url: config.auth.appending(path: path))
    request.httpMethod = "POST"
    request.httpBody = Data((form.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B").utf8)
    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    let (data, response) = try await client.data(for: request)
    guard let status = (response as? HTTPURLResponse)?.statusCode else { throw FoxClientError.invalidFrame }
    return (data, status)
  }

  private func setToken(_ token: Token) {
    self.token = token
    expires = Date().addingTimeInterval(TimeInterval(max(0, token.expires_in)))
  }
}

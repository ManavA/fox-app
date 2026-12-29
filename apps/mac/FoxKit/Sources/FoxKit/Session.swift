import CryptoKit
import Foundation

/// The host persists this opaque data in its credential store, scoped by origin and environment.
public protocol SessionStore: Sendable {
  func load(base: URL, environmentID: String) async throws -> Data?
  func save(_ value: Data?, base: URL, environmentID: String) async throws
}
struct SessionGrant: Codable, Sendable {
  let token: String
  let expires: Date
  let signingKey: Data?
  let renewable: Bool
}

extension Data {
  var url64: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(
      of: "/", with: "_"
    ).replacingOccurrences(of: "=", with: "")
  }
}
struct ProofKey: Sendable {
  let key: P256.Signing.PrivateKey
  init() { key = P256.Signing.PrivateKey() }
  init(_ data: Data) throws { key = try P256.Signing.PrivateKey(rawRepresentation: data) }
  var jwk: [String: String] {
    let point = key.publicKey.x963Representation
    return ["crv": "P-256", "kty": "EC", "x": point[1...32].url64, "y": point[33...64].url64]
  }
  func thumbprint() throws -> String {
    let data = try JSONSerialization.data(withJSONObject: jwk, options: .sortedKeys)
    return Data(SHA256.hash(data: data)).url64
  }
  func sign(_ method: String, url: URL, token: String? = nil) throws -> String {
    var target = URLComponents(url: url, resolvingAgainstBaseURL: false)
    target?.fragment = nil
    target?.query = nil
    guard let htu = target?.string else { throw FoxClientError.invalidEndpoint }
    let header = try JSONSerialization.data(withJSONObject: [
      "alg": "ES256", "typ": "dpop+jwt", "jwk": jwk,
    ]).url64
    var claims: [String: Any] = [
      "htm": method, "htu": htu, "iat": Int(Date().timeIntervalSince1970), "jti": UUID().uuidString,
    ]
    if let token { claims["ath"] = Data(SHA256.hash(data: Data(token.utf8))).url64 }
    let body = try JSONSerialization.data(withJSONObject: claims).url64
    let input = header + "." + body
    return try input + "." + key.signature(for: Data(input.utf8)).rawRepresentation.url64
  }
}

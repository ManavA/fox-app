import Foundation

/// A chat or terminal that opens on the other device after pairing.
package struct PhoneSession: Sendable, Equatable {
  package let environmentID, threadID: String
  package let terminalID: String?
  package var control = false

  package init(environmentID: String, threadID: String, terminalID: String? = nil) {
    self.environmentID = environmentID
    self.threadID = threadID
    self.terminalID = terminalID
  }

  package var controlScope: String { terminalID == nil ? "orchestration:operate" : "terminal:operate" }

  var scopes: [String] {
    ["orchestration:read"] + (terminalID == nil ? [] : ["terminal:read"]) + (control ? [controlScope] : [])
  }

  func link(at base: URL, code: String) throws -> URL {
    var target = ["environmentId": environmentID, "threadId": threadID]
    target["terminalId"] = terminalID
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let session = String(decoding: try encoder.encode(target), as: UTF8.self)
    return try phoneLink(at: base, code: code, query: [URLQueryItem(name: "session", value: session)])
  }
}

package struct PhoneCode: Sendable {
  package let id: String
  package let url: URL
  package let expires: Date

  package init(id: String, url: URL, expires: Date) {
    self.id = id
    self.url = url
    self.expires = expires
  }
}

package struct PhoneDevices: Sendable {
  package struct Device: Sendable, Equatable {
    package enum Kind: Sendable { case phone, tablet, other }
    package let id: String
    /// Nil when the app on it only gave its own name.
    package let name: String?
    package let kind: Kind
    package let connected: Bool
    package let added: String

    package init(id: String, name: String?, kind: Kind, connected: Bool, added: String = "") {
      self.id = id
      self.name = name.flatMap { Self.appNames.contains($0) ? nil : $0 }
      self.kind = kind
      self.connected = connected
      self.added = added
    }

    private static let appNames: Set = ["Fox Native", "Fox on this device"]
  }
  package var devices: [Device]
  package var openCodes: Set<String>

  package init(devices: [(id: String, name: String)], openCodes: Set<String>, waiting: Set<String> = []) {
    self.init(devices.map { Device(id: $0.id, name: $0.name, kind: .phone, connected: !waiting.contains($0.id)) }, openCodes: openCodes)
  }

  package init(_ devices: [Device], openCodes: Set<String> = []) {
    self.devices = devices
    self.openCodes = openCodes
  }
}

private func phoneLink(at base: URL, code: String, query: [URLQueryItem]? = nil) throws -> URL {
  var parts = URLComponents(url: base.appending(path: "pair"), resolvingAgainstBaseURL: false)
  var token = URLComponents()
  token.queryItems = [URLQueryItem(name: "token", value: code)]
  parts?.queryItems = query
  parts?.percentEncodedFragment = token.percentEncodedQuery
  guard let url = parts?.url else { throw FoxClientError.invalidEndpoint }
  return url
}

extension RemoteServer {
  package func phoneCode(at base: URL, for session: PhoneSession?) async throws -> PhoneCode {
    let credential = try await link.phoneCredential(scopes: session?.scopes)
    do {
      let url = try session?.link(at: base, code: credential.credential) ?? phoneLink(at: base, code: credential.credential)
      let expires = credential.expiresAt.flatMap { try? Date($0, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
      return PhoneCode(id: credential.id, url: url, expires: expires ?? .now + 300)
    } catch {
      try? await link.revokePhoneCredential(credential.id)
      throw error
    }
  }
}

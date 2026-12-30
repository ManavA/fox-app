import AppKit
import CryptoKit
import FoxKit
import Security

struct Destination: Codable, Equatable {
  let base: URL
  let environmentID: String
  let local: Bool

  static func origin(_ link: URL) throws -> URL {
    guard var parts = URLComponents(url: link, resolvingAgainstBaseURL: false),
      parts.path.hasSuffix("/pair"), parts.fragment != nil, parts.user == nil,
      parts.password == nil,
      let host = parts.host, !host.isEmpty,
      parts.scheme == "https"
        || (parts.scheme == "http" && ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host))
    else { throw FoxClientError.invalidEndpoint }
    parts.fragment = nil
    parts.query = nil
    parts.path.removeLast(5)
    guard let url = parts.url else { throw FoxClientError.invalidEndpoint }
    return url
  }
  var key: String { "workspace." + base.absoluteString + "#" + environmentID }
}

actor NativeKeychain: SessionStore {
  func workspaceKey(_ destination: Destination) throws -> SymmetricKey {
    let account = "drafts#" + destination.environmentID
    if let data = try load(base: destination.base, environmentID: account) {
      guard data.count == 32 else { throw FoxClientError.invalidFrame }
      return SymmetricKey(data: data)
    }
    let key = SymmetricKey(size: .bits256)
    try save(key.withUnsafeBytes { Data($0) }, base: destination.base, environmentID: account)
    return key
  }
  private func query(_ base: URL, _ id: String) -> [String: Any] {
    #if FOX_STORE
    let service = Bundle.main.bundleIdentifier!
    #else
    let service = "com.foxapp.native"
    #endif
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: base.absoluteString + "#" + id,
      kSecAttrSynchronizable as String: false,
    ]
    #if FOX_STORE
    query[kSecUseDataProtectionKeychain as String] = true
    #endif
    return query
  }
  func load(base: URL, environmentID: String) throws -> Data? {
    var q = query(base, environmentID)
    q[kSecReturnData as String] = true
    var result: CFTypeRef?
    let code = SecItemCopyMatching(q as CFDictionary, &result)
    if code == errSecItemNotFound { return nil }
    guard code == errSecSuccess else { throw FoxClientError.needsPairing }
    return result as? Data
  }
  func save(_ value: Data?, base: URL, environmentID: String) throws {
    var q = query(base, environmentID)
    guard let value else {
      let result = SecItemDelete(q as CFDictionary)
      guard result == errSecSuccess || result == errSecItemNotFound else {
        throw FoxClientError.needsPairing
      }
      return
    }
    let data = [kSecValueData as String: value]
    var code = SecItemUpdate(q as CFDictionary, data as CFDictionary)
    if code == errSecItemNotFound {
      q[kSecValueData as String] = value
      q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      code = SecItemAdd(q as CFDictionary, nil)
    }
    guard code == errSecSuccess else { throw FoxClientError.needsPairing }
  }
}

struct SavedWorkspace: Codable {
  func sealed(using key: SymmetricKey) throws -> Data {
    let bytes = try JSONEncoder().encode(self)
    guard let sealed = try AES.GCM.seal(bytes, using: key).combined else {
      throw FoxClientError.invalidFrame
    }
    return sealed
  }
  static func open(_ data: Data, using key: SymmetricKey) throws -> Self {
    let bytes = try AES.GCM.open(.init(combined: data), using: key)
    return try JSONDecoder().decode(Self.self, from: bytes)
  }
  struct Message: Codable {
    let text: String
    let files: [Attachment]
  }
  var pins: Set<String>?
  var tabs: Tabs
  var drafts: [String: Message]
  @MainActor init(_ w: Workspace) {
    pins = w.sidebar.pins
    tabs = w.p.restore ? w.tabs : Tabs()
    drafts = w.drafts.compactMapValues {
      $0.text.isEmpty && $0.files.isEmpty ? nil : Message(text: $0.text, files: $0.files)
    }
  }
  @MainActor func restore(_ w: Workspace) {
    w.sidebar.pins = pins ?? []
    if w.p.restore { w.tabs = tabs }
    w.drafts = drafts.mapValues { item in
      let draft = Draft(w.p)
      draft.text = item.text
      draft.files = item.files
      return draft
    }
  }
}

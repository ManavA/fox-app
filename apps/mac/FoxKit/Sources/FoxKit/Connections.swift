import Foundation

/// A phone, tablet, browser or other app that may use this computer. Sessions with one device key are one device.
package struct ConnectedDevice: Identifiable, Equatable, Sendable {
  package enum Kind: String, Sendable { case phone, tablet, browser, desktop, app }
  package enum Route: String, Sendable {
    case computer = "this-computer"
    case network, tailscale, relay
  }

  package let id: String
  /// The session to end. Ending it ends every session of its device key. Empty while only the key is trusted.
  package let session: String
  /// Fox Connect lets this key in again without a question, so the key itself must go.
  package let trusted: Bool
  /// It came in through Fox Connect, so its account can bring it back.
  package let usesConnect: Bool
  /// The label is nil when the app on it only gave its own name.
  package let label, system, browser, address: String?
  package let kind: Kind
  package let scopes: Set<String>
  package let connected: Bool
  package let route: Route?
  package let lastConnected, paired: Date?
  /// This app itself. It cannot be removed here.
  package let current: Bool

  package var wasConnected: Bool { connected || lastConnected != nil }
}

/// The sign-ins of one computer, kept current by the events of its server.
package struct AccessList: Equatable, Sendable {
  private var sessions = [String: JSONValue]()
  private var trusted = [String: JSONValue]()
  package private(set) var links = [JSONValue]()
  package private(set) var received = false

  package init() {}

  package mutating func apply(_ event: JSONValue) {
    let payload = event.fields["payload"]?.fields ?? [:]
    switch event.fields["type"]?.string {
    case "snapshot":
      received = true
      links = payload["pairingLinks"]?.elements ?? []
      sessions = [:]
      for session in payload["clientSessions"]?.elements ?? [] {
        if let id = session.fields["sessionId"]?.string { sessions[id] = session }
      }
      trusted = [:]
      for device in payload["connectDevices"]?.elements ?? [] {
        if let key = device.fields["proofKeyThumbprint"]?.string { trusted[key] = device }
      }
    case "clientUpserted":
      guard let id = payload["sessionId"]?.string else { return }
      var next = payload
      // Older servers leave these out of a change.
      for key in ["pairedComputer", "proofKeyThumbprint"] where next[key] == nil {
        next[key] = sessions[id]?.fields[key]
      }
      sessions[id] = .object(next)
    case "clientRemoved":
      if let id = payload["sessionId"]?.string { sessions[id] = nil }
    case "pairingLinkUpserted":
      let id = payload["id"]
      links.removeAll { $0.fields["id"] == id }
      links.append(.object(payload))
    case "pairingLinkRemoved":
      let id = payload["id"]
      links.removeAll { $0.fields["id"] == id }
    default: break
    }
  }

  package var outsideAgents: [ConnectedDevice] {
    var agents = [ConnectedDevice]()
    for session in sessions.values {
      guard session.fields["subject"]?.string == "mcp-client",
        session.fields["pairedComputer"]?.bool != true,
        let id = session.fields["sessionId"]?.string else { continue }
      agents.append(Self.device(id, [session], trusted: false))
    }
    return agents.sorted { ($0.label ?? "", $0.id) < ($1.label ?? "", $1.id) }
  }

  /// Without paired computers. Connected devices first, then the one seen last.
  package var devices: [ConnectedDevice] {
    let groups = Dictionary(grouping: sessions.values.filter { $0.fields["pairedComputer"]?.bool != true }) {
      $0.fields["proofKeyThumbprint"]?.string ?? $0.fields["sessionId"]?.string ?? ""
    }
    let keys = Set(sessions.values.compactMap { $0.fields["proofKeyThumbprint"]?.string })
    let away = trusted.filter { !keys.contains($0.key) }.mapValues { device in
      [JSONValue.object(["client": device.fields["client"] ?? .null, "issuedAt": device.fields["approvedAt"] ?? .null])]
    }
    return groups.merging(away) { group, _ in group }.map { Self.device($0.key, $0.value, trusted: trusted[$0.key] != nil) }.sorted { first, second in
      if first.connected != second.connected { return first.connected }
      let a = first.lastConnected ?? .distantPast, b = second.lastConnected ?? .distantPast
      return a == b ? first.id < second.id : a > b
    }
  }

  private static func device(_ id: String, _ group: [JSONValue], trusted: Bool) -> ConnectedDevice {
    func date(_ session: JSONValue, _ key: String) -> Date? {
      guard let text = session.fields[key]?.string else { return nil }
      return (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        ?? (try? Date(text, strategy: .iso8601))
    }
    func live(_ session: JSONValue) -> Bool { session.fields["connected"]?.bool == true }
    let newest = group.max { first, second in
      if live(first) != live(second) { return live(second) }
      let a = date(first, "issuedAt") ?? .distantPast, b = date(second, "issuedAt") ?? .distantPast
      return a == b ? (first.fields["sessionId"]?.string ?? "") < (second.fields["sessionId"]?.string ?? "") : a < b
    } ?? .null
    let client = newest.fields["client"]?.fields ?? [:]
    let system = client["os"]?.string, browser = client["browser"]?.string, label = client["label"]?.string
    // Phone app 1.0.0 says neither its kind nor its system, and the server takes it for a desktop.
    let oldPhone = system == nil && client["userAgent"]?.string?.hasPrefix("FoxApp") == true && label != "Fox on this Mac"
    let kind: ConnectedDevice.Kind = switch client["deviceType"]?.string {
    case "mobile": .phone
    case "tablet": .tablet
    case "bot": .app
    default: oldPhone || ["iOS", "iPadOS", "Android"].contains(system ?? "") ? .phone : browser == nil || browser == "Electron" ? .desktop : .browser
    }
    return ConnectedDevice(id: id, session: newest.fields["sessionId"]?.string ?? "", trusted: trusted,
      usesConnect: trusted || group.contains { $0.fields["subject"]?.string == "cloud-connect" },
      label: label.flatMap { PhoneDevices.Device.appNames.contains($0) ? nil : $0 }, system: system, browser: browser, address: client["ipAddress"]?.string, kind: kind,
      scopes: Set((newest.fields["scopes"] ?? newest.fields["permissions"])?.elements.compactMap(\.string) ?? []),
      connected: group.contains(where: live),
      route: newest.fields["route"]?.string.flatMap(ConnectedDevice.Route.init),
      lastConnected: group.compactMap { date($0, "lastConnectedAt") }.max(),
      paired: group.compactMap { date($0, "issuedAt") }.min(),
      current: group.contains { $0.fields["current"]?.bool == true })
  }
}

/// The devices that were already named once. It outlives a restart.
package struct DeviceMemory: Codable, Equatable, Sendable {
  private var known: Set<String>?

  package init() {}

  /// The devices that are connected for the first time. The very first list only fills the memory.
  package mutating func arrivals(_ devices: [ConnectedDevice]) -> [ConnectedDevice] {
    let devices = devices.filter { !$0.current && $0.kind != .app }
    guard let known else {
      self.known = Set(devices.filter(\.wasConnected).map(\.id))
      return []
    }
    let new = devices.filter { $0.connected && !known.contains($0.id) }
    self.known = known.intersection(devices.map(\.id)).union(new.map(\.id))
    return new
  }
}

extension ProjectSettingsHost {
  package func accessList() async throws -> AccessList {
    var list = AccessList()
    list.apply(try await projectSettingsRequest("subscribeAuthAccess", [:]))
    return list
  }

  /// Ends the devices that fit now, never this app itself. One that is gone already stops nothing.
  package func signOut(_ fits: @Sendable (ConnectedDevice) -> Bool) async throws {
    var failed = [String: Error]()
    for device in try await accessList().devices where !device.current && fits(device) {
      do {
        _ = device.trusted
          ? try await projectSettingsRequest("auth.revokeDevice", ["proofKeyThumbprint": .string(device.id)])
          : try await projectSettingsRequest("auth.revoke", ["sessionId": .string(device.session)])
      } catch { failed[device.id] = error }
    }
    guard !failed.isEmpty else { return }
    let left = try await accessList().devices.map(\.id)
    if let error = failed.first(where: { left.contains($0.key) })?.value { throw error }
  }
}

extension RemoteServer {
  package func accessEvents() -> AsyncThrowingStream<JSONValue, Error> { connectionEvents("subscribeAuthAccess") }
  package func pairingSnapshots() -> AsyncThrowingStream<JSONValue, Error> { connectionEvents("pairing.subscribe") }

  private func connectionEvents(_ tag: String) -> AsyncThrowingStream<JSONValue, Error> {
    decodedStream(tag, [String: String]()) { try JSONDecoder().decode(Chunk<JSONValue>.self, from: $0).values }
  }
}

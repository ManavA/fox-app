import Foundation

/// Marks a chat, project or group with the computer that owns it.
package enum ComputerID {
  static let open: UInt8 = 0x1e
  static let close: UInt8 = 0x1f

  package static func join(_ computer: String?, _ id: String) -> String {
    guard let computer, !id.isEmpty else { return id }
    return "\u{1e}" + computer + "\u{1f}" + id
  }

  /// Stands for anything on this computer.
  package static func any(_ computer: String?) -> String { join(computer, "any") }

  package static func split(_ value: String) -> (computer: String?, id: String) {
    let bytes = value.utf8
    guard bytes.first == open, let end = bytes.firstIndex(of: close) else { return (nil, value) }
    return (String(value[bytes.index(after: bytes.startIndex)..<end]), String(value[bytes.index(after: end)...]))
  }

  package static func computer(_ value: String?) -> String? {
    guard let value, value.utf8.first == open else { return nil }
    return split(value).computer
  }

  package static func local(_ value: String) -> String {
    value.utf8.first == open ? split(value).id : value
  }

  private static func allowed(_ byte: UInt8) -> Bool {
    switch byte {
    case 0x30...0x39, 0x41...0x5a, 0x61...0x7a, 0x2d, 0x2e, 0x5f, 0x3a: true
    default: false
    }
  }

  /// Removes the marks from encoded JSON and names the only computer that they point to.
  static func strip(_ json: Data) throws -> (computer: String?, json: Data) {
    let first = Array("\\u001e".utf8), last = Array("\\u001f".utf8)
    guard json.range(of: Data(first)) != nil else { return (nil, json) }
    let bytes = [UInt8](json)
    var result = [UInt8]()
    result.reserveCapacity(bytes.count)
    var computer: String?
    var index = 0
    func matches(_ pattern: [UInt8], at start: Int) -> Bool {
      start + pattern.count <= bytes.count && bytes[start..<(start + pattern.count)].elementsEqual(pattern)
    }
    while index < bytes.count {
      guard bytes[index] == 0x5c else {
        result.append(bytes[index])
        index += 1
        continue
      }
      if matches(first, at: index) {
        var end = index + first.count
        while end < bytes.count, allowed(bytes[end]) { end += 1 }
        if end > index + first.count, matches(last, at: end) {
          let name = String(decoding: bytes[(index + first.count)..<end], as: UTF8.self)
          if let computer, computer != name {
            throw FoxClientError.rejected("These items belong to different computers.")
          }
          computer = name
          index = end + last.count
          continue
        }
      }
      result.append(bytes[index])
      if index + 1 < bytes.count { result.append(bytes[index + 1]) }
      index += 2
    }
    return (computer, Data(result))
  }

  private static let owners = Set([
    "threadId", "projectId", "swarmId", "leadThreadId", "targetThreadId", "childThreadId", "parentThreadId", "sourceThreadId",
  ].map { Array($0.utf8) })

  static func namesOwnItem(_ json: Data) -> Bool {
    let text = String(decoding: json, as: UTF8.self)
    return ["\"threadId\":\"", "\"projectId\":\""].contains { key in
      var rest = text[...]
      while let found = rest.range(of: key) {
        rest = rest[found.upperBound...]
        if !rest.hasPrefix("\\u001e"), !rest.hasPrefix("\"") { return true }
      }
      return false
    }
  }

  /// Adds the mark to every chat and project reference in a compact JSON reply.
  static func mark(_ json: Data, _ computer: String?) -> Data {
    guard let computer else { return json }
    let bytes = [UInt8](json)
    let mark = Array(("\\u001e" + computer + "\\u001f").utf8)
    var result = [UInt8]()
    result.reserveCapacity(bytes.count + 256)
    var index = 0
    var keyStart = 0
    var inside = false
    while index < bytes.count {
      let byte = bytes[index]
      result.append(byte)
      index += 1
      if inside {
        if byte == 0x5c, index < bytes.count {
          result.append(bytes[index])
          index += 1
        } else if byte == 0x22 {
          inside = false
          if index + 2 < bytes.count, bytes[index] == 0x3a, bytes[index + 1] == 0x22, bytes[index + 2] != 0x22,
            index - keyStart <= 16, owners.contains(Array(bytes[keyStart..<(index - 1)]))
          {
            result.append(0x3a)
            result.append(0x22)
            result.append(contentsOf: mark)
            index += 2
            inside = true
            keyStart = index
          }
        }
      } else if byte == 0x22 {
        inside = true
        keyStart = index
      }
    }
    return Data(result)
  }
}

extension NamedChatGroup {
  func marked(_ computer: String) -> Self {
    .init(id: ComputerID.join(computer, id), name: name, icon: icon)
  }
}

extension Chat {
  package func marked(_ computer: String?) -> Self {
    guard let computer else { return self }
    var copy = self
    copy.id = ComputerID.join(computer, id)
    copy.projectID = ComputerID.join(computer, projectID)
    copy.parentID = parentID.map { ComputerID.join(computer, $0) }
    copy.sideChatParentID = sideChatParentID.map { ComputerID.join(computer, $0) }
    copy.namedGroup = namedGroup?.marked(computer)
    return copy
  }
}

extension Project {
  package func marked(_ computer: String?) -> Self {
    guard let computer else { return self }
    var copy = self
    copy.id = ComputerID.join(computer, id)
    return copy
  }
}

extension OlderSettledShelf {
  package func marked(_ computer: String?) -> Self {
    guard let computer else { return self }
    return .init(before: before, asOfSequence: asOfSequence,
      counts: counts.map { .init(projectId: ComputerID.join(computer, $0.projectId), count: $0.count) })
  }

  var local: Self {
    .init(before: before, asOfSequence: asOfSequence,
      counts: counts.map { .init(projectId: ComputerID.local($0.projectId), count: $0.count) })
  }
}

extension ShellState {
  package func marked(_ computer: String?) -> Self {
    guard let computer else { return self }
    var copy = self
    copy.projects = projects.map { $0.marked(computer) }
    copy.chats = chats.map { $0.marked(computer) }
    copy.groups = groups.map {
      ChatGroup(id: ComputerID.join(computer, $0.id), title: $0.title,
        workerIDs: $0.workerIDs.map { ComputerID.join(computer, $0) })
    }
    copy.olderSettled = olderSettled?.marked(computer)
    return copy
  }

  package mutating func append(_ other: Self) {
    projects += other.projects
    chats += other.chats
    groups += other.groups
  }

  package mutating func markStale() { stale = true }
}

extension TerminalInfo {
  func marked(_ computer: String) -> Self {
    var copy = self
    copy.threadId = ComputerID.join(computer, threadId)
    return copy
  }
}

extension ChatUpdate {
  func marked(_ computer: String?) -> Self {
    guard let computer else { return self }
    func mark(_ message: ChatMessage) -> ChatMessage {
      guard let target = message.targetChatID else { return message }
      var copy = message
      copy.targetChatID = ComputerID.join(computer, target)
      return copy
    }
    return switch self {
    case .snapshot(let rows): .snapshot(rows.map(mark))
    case .upsert(let row): .upsert(mark(row))
    case .remove: self
    }
  }
}

/// The connections that one window can reach next to its own.
final class ComputerRoutes: @unchecked Sendable {
  private let lock = NSLock()
  private var links: [String: Link] = [:]
  subscript(_ computer: String) -> Link? {
    get { lock.withLock { links[computer] } }
    set { lock.withLock { links[computer] = newValue } }
  }
}

/// Sends each request to the computer named by its references.
struct ComputerRouter: Sendable {
  let link: Link
  var computer: String?
  var routes: ComputerRoutes?

  init(_ link: Link, computer: String? = nil, routes: ComputerRoutes? = nil) {
    self.link = link
    self.computer = computer
    self.routes = routes
  }

  var model: FoxModel { link.model }

  private func target(_ owner: String?) throws -> (link: Link, computer: String?) {
    guard let owner, owner != computer else { return (link, computer) }
    guard let other = routes?[owner] else {
      throw FoxClientError.rejected("This item is on a computer that is not connected.")
    }
    return (other, owner)
  }

  private func target(of id: String) throws -> (link: Link, computer: String?, id: String) {
    let parts = ComputerID.split(id)
    let owner = try target(parts.computer)
    return (owner.link, owner.computer, parts.id)
  }

  private func prepared<T: Encodable>(_ payload: T) throws -> (link: Link, computer: String?, json: Data) {
    let encoded = try JSONEncoder().encode(payload)
    let (owner, json) = try ComputerID.strip(encoded)
    if owner != nil, computer == nil, ComputerID.namesOwnItem(encoded) {
      throw FoxClientError.rejected("These items belong to different computers.")
    }
    let place = try target(owner)
    return (place.link, place.computer, json)
  }

  func call<T: Encodable & Sendable>(_ tag: String, _ payload: T) async throws {
    let request = try prepared(payload)
    _ = try await request.link.send(tag, request.json)
  }

  func response<T: Encodable & Sendable>(
    _ tag: String, _ payload: T, timeout: Duration = .seconds(30), marking: Bool = true
  ) async throws -> Data {
    let request = try prepared(payload)
    let data = try await request.link.send(tag, request.json, timeout: timeout)
    return marking ? ComputerID.mark(data, request.computer) : data
  }

  func snapshot(_ tag: String) async throws -> Data { try await snapshot(tag, [String: String]()) }
  func snapshot<T: Encodable & Sendable>(_ tag: String, _ payload: T) async throws -> Data {
    let request = try prepared(payload)
    return ComputerID.mark(try await request.link.send(tag, request.json, snapshot: true), request.computer)
  }

  func subscribe(_ feed: Feed) async {
    do {
      switch feed {
      case .decoded(let tag, let payload, let reconnect, let sink):
        let request = try prepared(payload)
        let input: any Encodable & Sendable = request.computer == nil ? payload : RawJSON(data: request.json)
        await request.link.subscribe(.decoded(tag, input, reconnect: reconnect, sink),
          computer: request.computer)
      case .commandOutput(let chat, let item, let sink):
        let place = try target(of: chat)
        await place.link.subscribe(.commandOutput(place.id, item, sink), computer: place.computer)
      case .timeline(let chat, let sink):
        let place = try target(of: chat)
        await place.link.subscribe(.timeline(place.id, sink), computer: place.computer)
      case .chat(let chat, let sink):
        let place = try target(of: chat)
        await place.link.subscribe(.chat(place.id, sink), computer: place.computer)
      case .terminal(let ref, let size, let sink):
        let place = try target(of: ref.chatID)
        await place.link.subscribe(.terminal(.init(chatID: place.id, terminalID: ref.terminalID), size, sink),
          computer: place.computer)
      case .terminals, .shell:
        await link.subscribe(feed, computer: computer)
      }
    } catch { feed.finish(error) }
  }

  func resize(_ ref: TerminalRef, _ size: TerminalSize, takeOver: Bool? = nil) async throws {
    let place = try target(of: ref.chatID)
    try await place.link.resize(.init(chatID: place.id, terminalID: ref.terminalID), size, takeOver: takeOver)
  }

  func messageTarget(_ ref: TerminalRef) async -> TerminalMessageTarget? {
    guard let place = try? target(of: ref.chatID) else { return nil }
    return await place.link.messageTarget(.init(chatID: place.id, terminalID: ref.terminalID))
  }

  func directory(_ id: String) async -> String? {
    guard let place = try? target(of: id) else { return nil }
    return await place.link.directory(place.id)
  }

  func threadWorktree(_ id: String) async -> String? {
    guard let place = try? target(of: id) else { return nil }
    return await place.link.threadWorktree(place.id)
  }

  @discardableResult
  func mergeOlderSettled(_ page: OlderSettledPage, for shelf: OlderSettledShelf, near id: String? = nil) async throws
    -> [Chat]
  {
    let place = try target(ComputerID.computer(id) ?? computer)
    return try await place.link.mergeOlderSettled(page, for: shelf.local).map { $0.marked(place.computer) }
  }

  func chatPullRequestDiff(_ body: Data) async throws -> ChatPullRequestDiff {
    let (owner, json) = try ComputerID.strip(body)
    return try await target(owner).link.chatPullRequestDiff(json)
  }

  func download(_ path: String, to file: URL, progress: @Sendable (FileFetchProgress) -> Void) async throws {
    try await link.download(path, to: file, progress: progress)
  }
  func transfer(_ path: String, bytes: Data? = nil, mime: String? = nil,
    uploadProgress: (@Sendable (Double) -> Void)? = nil
  ) async throws -> Data {
    try await link.transfer(path, bytes: bytes, mime: mime, uploadProgress: uploadProgress)
  }

  func watch(_ sink: AsyncStream<ConnectionState>.Continuation) async { await link.watch(sink) }
  func close() async { await link.close() }
  func cut() async { await link.cut() }
  func notify(_ signal: ServerSignal) async { await link.notify(signal) }
  func reloadShell() async throws { try await link.reloadShell() }
  func signOut() async throws { try await link.signOut() }
  func revoke(_ id: String) async throws { try await link.revoke(id) }
  func revokeDevice(_ key: String) async throws { try await link.revokeDevice(key) }
  func refresh() async throws { try await link.refresh() }
  func pairingToken() async throws -> String { try await link.pairingToken() }
  func setDeviceTelemetry(_ choice: DeviceTelemetry) async { await link.setDeviceTelemetry(choice) }
  func phoneCredential(scopes: [String]? = nil) async throws -> SignIn.PhoneCredential { try await link.phoneCredential(scopes: scopes) }
  func revokePhoneCredential(_ id: String) async throws { try await link.revokePhoneCredential(id) }
  func voiceModels(action: VoiceModelAction?, id: String?) async throws -> VoiceModelCatalog {
    try await link.voiceModels(action: action, id: id)
  }
  #if os(macOS) && !FOX_STORE
    func desktopActivity(_ method: String, handoff: UUID?) async throws -> Bool {
      try await link.desktopActivity(method, handoff: handoff)
    }
    func openPreviewTunnel(port: UInt16) async throws -> URLSessionWebSocketTask {
      try await link.openPreviewTunnel(port: port)
    }
  #endif
}

struct RawJSON: Encodable, Sendable {
  let data: Data
  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encode(JSONDecoder().decode(JSONValue.self, from: data))
  }
}

extension RemoteServer {
  /// The same connection, with every reference marked as belonging to this computer.
  package func marked(as computer: String) -> RemoteServer { RemoteServer(marking: self, as: computer) }
  package var markedComputer: String? { link.computer }

  package func reach(_ computer: String, through server: RemoteServer) {
    routes[computer] = server.link.link
  }
  package func leave(_ computer: String) { routes[computer] = nil }
  package func disconnect() async { await link.close() }

  func markedStream<T: Sendable>(
    _ source: AsyncThrowingStream<T, Error>, _ change: @escaping @Sendable (T) -> T
  ) -> AsyncThrowingStream<T, Error> {
    AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { sink in
      let task = Task.detached {
        do {
          for try await value in source { sink.yield(change(value)) }
          sink.finish()
        } catch { sink.finish(throwing: error) }
      }
      sink.onTermination = { _ in task.cancel() }
    }
  }
}

extension ConnectionState {
  package var isReady: Bool { if case .ready = self { true } else { false } }
}

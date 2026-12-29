import Foundation

public struct FoxModel: Codable, Sendable {
  public let instanceId, model: String
  public init(instanceId: String, model: String) {
    self.instanceId = instanceId
    self.model = model
  }
}

public final class RemoteServer: FoxServer {
  let link: Link

  public convenience init(pairingLink: URL, model: FoxModel, expectedEnvironmentID: String? = nil)
    throws
  {
    let endpoint = try Endpoint(link: pairingLink)
    try self.init(
      base: endpoint.base, credential: endpoint.credential, model: model,
      expectedEnvironmentID: expectedEnvironmentID)
  }

  public convenience init(
    base: URL, credential: FoxCredential, model: FoxModel, expectedEnvironmentID: String? = nil
  ) throws {
    self.init(
      auth: SignIn(
        try Endpoint(base: base, credential: credential), expectedID: expectedEnvironmentID),
      model: model)
  }
  init(auth: SignIn, model: FoxModel) { link = Link(auth: auth, model: model) }
  deinit { Task { [link] in await link.close() } }

  public func connection() -> AsyncStream<ConnectionState> {
    AsyncStream { c in Task { [link] in await link.watch(c) } }
  }
  public func shell() -> AsyncThrowingStream<ShellState, Error> {
    AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { c in
      Task { [link] in await link.subscribe(.shell(c)) }
    }
  }
  public func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> {
    AsyncThrowingStream { c in Task { [link] in await link.subscribe(.chat(id, c)) } }
  }
  public func send(_ command: FoxCommand) async throws { try await link.dispatch(command) }
  public func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    RemoteTerminal(server: self, ref: ref, size: size)
  }
}

package enum GridEvent: Sendable {
  case size(TerminalSize)
  case terminal(TerminalEvent)
}

package protocol GridSession: TerminalSession {
  func gridEvents() -> AsyncThrowingStream<GridEvent, Error>
  func takeOver(_ size: TerminalSize) async throws
  func reply(_ bytes: Data) async throws
}

enum TerminalSink: Sendable {
  case plain(AsyncThrowingStream<TerminalEvent, Error>.Continuation)
  case grid(AsyncThrowingStream<GridEvent, Error>.Continuation)
  func finish(throwing error: Error?) {
    switch self {
    case .plain(let c): c.finish(throwing: error)
    case .grid(let c): c.finish(throwing: error)
    }
  }
  func yield(_ event: TerminalEvent) {
    switch self {
    case .plain(let c): c.yield(event)
    case .grid(let c): c.yield(.terminal(event))
    }
  }
  func resize(_ cols: Int?, _ rows: Int?) {
    if case .grid(let c) = self, let cols, let rows,
      (1...1000).contains(cols), (1...500).contains(rows)
    {
      c.yield(.size(.init(cols: cols, rows: rows)))
    }
  }
}

private struct RemoteTerminal: GridSession {
  let server: RemoteServer
  let ref: TerminalRef
  let size: TerminalSize
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { c in Task { await server.link.subscribe(.terminal(ref, size, .plain(c))) }
    }
  }
  func gridEvents() -> AsyncThrowingStream<GridEvent, Error> {
    AsyncThrowingStream { c in Task { await server.link.subscribe(.terminal(ref, size, .grid(c))) }
    }
  }
  func takeOver(_ size: TerminalSize) async throws {
    try await server.link.resize(ref, size, takeOver: true)
  }
  func reply(_ bytes: Data) async throws {
    try await send(bytes, reply: true)
  }
  func write(_ bytes: Data) async throws {
    try await send(bytes, reply: nil)
  }
  private func send(_ bytes: Data, reply: Bool?) async throws {
    guard let text = String(data: bytes, encoding: .utf8) else {
      throw FoxClientError.unsupportedEncoding
    }
    var chunk = ""
    var length = 0
    for scalar in text.unicodeScalars {
      let width = scalar.utf16.count
      if length + width > Wire.writeLimit {
        try await server.link.call(
          Wire.write,
          WireWrite(threadId: ref.chatID, terminalId: ref.terminalID, data: chunk, reply: reply))
        length = 0
        chunk.removeAll(keepingCapacity: true)
      }
      length += width
      chunk.unicodeScalars.append(scalar)
    }
    if !chunk.isEmpty {
      try await server.link.call(
        Wire.write,
        WireWrite(threadId: ref.chatID, terminalId: ref.terminalID, data: chunk, reply: reply))
    }
  }
  func resize(_ size: TerminalSize) async throws {
    try await server.link.resize(ref, size)
  }
}

// Creation requires explicit nulls for an unbranched workspace. Swift omits nil optionals.
struct WireNull: Codable, Sendable {
  init() {}
  init(from decoder: Decoder) throws {
    guard try decoder.singleValueContainer().decodeNil() else { throw FoxClientError.invalidFrame }
  }
  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encodeNil()
  }
}

enum Feed: Sendable {
  case shell(AsyncThrowingStream<ShellState, Error>.Continuation)
  case chat(String, AsyncThrowingStream<ChatUpdate, Error>.Continuation)
  case terminal(TerminalRef, TerminalSize, TerminalSink)

  func finish(_ error: Error?) {
    switch self {
    case .shell(let c): c.finish(throwing: error)
    case .chat(_, let c): c.finish(throwing: error)
    case .terminal(_, _, let c): c.finish(throwing: error)
    }
  }
}

extension Link {
  func dispatch(_ command: FoxCommand) async throws {
    let key = UUID().uuidString
    switch command {
    case .newChat(let project, let id, let title):
      try await call(
        Wire.dispatch,
        WireCreate(
          type: Wire.threadCreate, commandId: key, threadId: id, projectId: project, title: title,
          createdBy: "user", creationSource: "web", modelSelection: model,
          runtimeMode: "approval-required", interactionMode: "default", branch: WireNull(),
          worktreePath: WireNull()))
    case .message(let id, let text):
      try await call(
        Wire.dispatch,
        WireSend(
          type: Wire.messageDispatch, commandId: key, threadId: id, createdBy: "user",
          creationSource: "web", messageId: UUID().uuidString, text: text, attachments: [],
          dispatchMode: ["type": "start_immediately"]))
    case .answer(let id, let request, let answers):
      try await call(
        Wire.dispatch,
        WireAnswer(
          type: Wire.runtimeRequestRespond, commandId: key, threadId: id, requestId: request,
          answers: answers))
    case .rename(let id, let title):
      try await call(
        Wire.dispatch,
        WireRename(type: Wire.threadMetadataUpdate, commandId: key, threadId: id, title: title))
    case .archive(let id):
      try await call(
        Wire.dispatch, WireAction(type: Wire.threadArchive, commandId: key, threadId: id))
    case .unarchive(let id):
      try await call(
        Wire.dispatch, WireAction(type: Wire.threadUnarchive, commandId: key, threadId: id))
    case .stop(let id):
      try await call(Wire.dispatch, WireAction(type: Wire.threadStop, commandId: key, threadId: id))
    }
  }
}

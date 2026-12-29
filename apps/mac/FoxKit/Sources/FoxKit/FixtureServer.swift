import Foundation

public actor FixtureServer: FoxServer {
  private var state: ShellState
  private var history: [ChatID: [ChatMessage]] = [:]
  private var archived: [ChatID: Chat] = [:]
  private var shells: [UUID: AsyncThrowingStream<ShellState, Error>.Continuation] = [:]
  private var chats: [UUID: (ChatID, AsyncThrowingStream<ChatUpdate, Error>.Continuation)] = [:]

  public init() {
    let titles = [
      "Keep the map centred during zoom", "Release offline maps", "Tile cache",
      "Route planning", "Compass calibration", "Export GPX", "Search the star catalogue",
      "Night mode contrast",
    ]
    let now = Date()
    let rows = titles.enumerated().map { i, title in
      Chat(id: "chat-\(i)", projectID: i < 6 ? "trail" : "sky", title: title,
           status: ChatStatus.allCases[i % 4], updatedAt: now.addingTimeInterval(Double(-i * 600)),
           parentID: (2...5).contains(i) ? "chat-1" : nil)
    }
    state = ShellState(projects: [
      Project(id: "trail", name: "Trail Atlas", path: "~/Projects/trail-atlas"),
      Project(id: "sky", name: "Night Sky", path: "~/Projects/night-sky"),
    ], chats: rows, groups: [
      ChatGroup(id: rows[1].id, title: rows[1].title, workerIDs: rows[2...5].map(\.id))
    ])
    for row in rows {
      history[row.id] = [ChatMessage(id: row.id, role: .user, text: row.title, createdAt: row.updatedAt)]
    }
    var log = [ChatMessage]()
    func add(_ role: ChatMessage.Role, _ text: String, _ options: [String] = []) {
      log.append(ChatMessage(id: "item-\(log.count)", role: role, text: text,
        createdAt: now.addingTimeInterval(Double(log.count - 5006)), options: options))
    }
    for i in 1...1250 {
      add(.user, "Check the saved viewport for trail \(i) at zoom \(i % 16).")
      add(.tool, "swift test --filter ViewportTests/trail\(i)")
      add(.assistant, "The centre moved \(i % 7) pixels east on restore. The north edge stayed fixed.")
      add(.tool, "Recorded sample \(i) in viewport.csv")
    }
    add(.user, "Why does the map drift when I pinch? Keep the point beneath my fingers still.")
    add(.tool, "Read MapCamera.swift · lines 41–86")
    add(.assistant, "The camera scales about the origin. Translate to the pinch point first.\n\n```swift\nlet offset = (centre - anchor) * scale\ncentre = anchor + offset\n```")
    add(.diff, "--- a/MapCamera.swift\n+++ b/MapCamera.swift\n@@ -51 +51 @@\n-centre *= scale\n+centre = anchor + (centre - anchor) * scale")
    add(.tool, "swift test --filter MapCameraTests\n12 tests passed in 0.31 s")
    add(.question, "Where should keyboard zoom focus?", ["Map centre", "Pointer position"])
    history[rows[0].id] = log
  }

  public nonisolated func connection() -> AsyncStream<ConnectionState> {
    AsyncStream { $0.yield(.ready(ServerInfo(name: "Preview", version: "1.0"))) }
  }

  public nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> {
    AsyncThrowingStream { stream in Task { await watch(stream) } }
  }

  private func watch(_ stream: AsyncThrowingStream<ShellState, Error>.Continuation) {
    let key = UUID()
    shells[key] = stream
    stream.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    stream.yield(state)
  }

  public nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> {
    AsyncThrowingStream { stream in Task { await watch(id, stream) } }
  }

  private func watch(_ id: ChatID, _ stream: AsyncThrowingStream<ChatUpdate, Error>.Continuation) {
    let key = UUID()
    chats[key] = (id, stream)
    stream.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    stream.yield(.snapshot(history[id] ?? []))
  }

  private func remove(_ key: UUID) {
    chats[key] = nil
    shells[key] = nil
  }

  public func send(_ command: FoxCommand) async throws {
    switch command {
    case let .newChat(project, id, title):
      state.chats.append(Chat(id: id, projectID: project, title: title, status: .idle, updatedAt: Date()))
    case let .message(id, text):
      append(id, text)
    case let .answer(id, _, answers):
      append(id, answers.values.sorted().joined(separator: ", "))
    case let .rename(id, title):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { state.chats[i].title = title }
    case let .stop(id):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { state.chats[i].status = .idle }
    case let .archive(id):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { archived[id] = state.chats.remove(at: i) }
    case let .unarchive(id):
      if let row = archived.removeValue(forKey: id) { state.chats.append(row) }
    }
    for stream in shells.values { stream.yield(state) }
  }

  private func append(_ id: ChatID, _ text: String) {
    let row = ChatMessage(id: UUID().uuidString, role: .user, text: text, createdAt: Date())
    history[id, default: []].append(row)
    for (key, stream) in chats.values where key == id { stream.yield(.upsert(row)) }
    if let i = state.chats.firstIndex(where: { $0.id == id }) {
      state.chats[i].status = .working
      state.chats[i].updatedAt = row.createdAt
    }
  }

  public nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    FixtureTerminal()
  }
}

private final class FixtureTerminal: TerminalSession {
  let pair = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
  init() {
    let prompt = "\u{1b}[36mtrail-atlas\u{1b}[0m $ "
    pair.continuation.yield(.snapshot(Data((prompt + "swift test\r\n\u{1b}[32m✓ 12 passed\u{1b}[0m\r\n" + prompt).utf8)))
    pair.continuation.yield(.title("Trail Atlas"))
  }
  func events() -> AsyncThrowingStream<TerminalEvent, Error> { pair.stream }
  func write(_ bytes: Data) async throws { pair.continuation.yield(.output(bytes)) }
  func resize(_ size: TerminalSize) async throws {}
  deinit { pair.continuation.finish() }
}

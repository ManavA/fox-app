import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

actor NoticeProbe: FoxServer, ChatNoticeServer, FileNameSource, TeamServer, ComposerServer, ChatProgramServer, CopyFilesHost {
  private(set) var calls = [String]()
  private let inner = FixtureServer()
  var fails = false
  var sendFails = false
  func fail(_ value: Bool) { fails = value }
  func failSend(_ value: Bool) { sendFails = value }
  private func note(_ call: String) throws {
    calls.append(call)
    if fails { throw CocoaError(.fileNoSuchFile) }
  }

  nonisolated func connection() -> AsyncStream<ConnectionState> { inner.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { inner.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { inner.chat(id) }
  func send(_ command: FoxCommand) async throws {
    if case .deliver(_, let text, _, _, _, _) = command { calls.append("send " + text) }
    if case .firstMessage(let first) = command { calls.append("first " + first.initialMessage.text) }
    if sendFails { throw FoxClientError.disconnected }
  }
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { inner.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { inner.terminal(ref, size: size) }

  private var programRefusal: String?
  func refuseProgram(_ reason: String?) { programRefusal = reason }
  func openProgram(_ chat: String, model: FoxModel?, size: TerminalSize) async throws {
    if let programRefusal { throw FoxClientError.rejected(programRefusal) }
    try note("open \(model?.model ?? "")")
  }
  private var closeHeld = false
  func holdClose(_ value: Bool) { closeHeld = value }
  func closeProgram(_ chat: String) async throws {
    while closeHeld { try await Task.sleep(for: .milliseconds(10)) }
    try note("close")
  }

  func setLimitWait(_ chat: String, limit: ChatLimit, waits: Bool) async throws { try note("wait \(limit.runID) \(waits)") }
  func continueAfterLimit(_ chat: String, run: String, with model: FoxModel) async throws { try note("continue \(run) \(model.model)") }
  func guestShare(_ chat: String) async throws -> GuestShare? { nil }
  func stopGuestShare(_ chat: String, share: String) async throws { try note("stop \(share)") }
  func answerGuest(_ chat: String, message: String, send: Bool) async throws { try note("guest \(message) \(send)") }
  nonisolated func clashes() -> AsyncThrowingStream<[ChatClash], Error> { AsyncThrowingStream { _ in } }
  func tellClash(_ id: String) async throws { try note("tell \(id)") }
  func cancelHandoff(_ chat: String, handoff: String) async throws { try note("keep \(handoff)") }

  nonisolated func copyQuestions(_ chat: String) -> AsyncThrowingStream<CopyQuestion?, Error> { AsyncThrowingStream { _ in } }
  func copyFiles(_ chat: String, files: [String], folders: [String]) async throws { try note("copy \(files) \(folders)") }

  var uploadFails = false
  func failUpload(_ value: Bool) { uploadFails = value }
  func upload(name: String, mime: String, data: Data) async throws -> FoxKit.Attachment {
    calls.append("upload " + name)
    if uploadFails { throw FoxClientError.disconnected }
    return .init(type: .file, id: name, name: name, mimeType: mime, sizeBytes: data.count)
  }
  func race(_ chat: String, task: String, agents: [DraftRaceAgent], attachments: [FoxKit.Attachment]) async throws {
    try note("race \(task) \(agents.map(\.model)) \(attachments.map(\.name))")
  }
  private(set) var team = [TeamWorker]()
  private var deaf = Set<String>()
  func gather(_ workers: [TeamWorker], deaf: Set<String> = []) { team = workers; self.deaf = deaf }
  nonisolated func promptSuggestions(_ chat: String) -> AsyncThrowingStream<PromptSuggestion?, Error> { AsyncThrowingStream { _ in } }
  func teamWorkers(_ lead: String) async throws -> [TeamWorker] { team }
  func tellWorker(_ worker: String, message: String) async throws {
    if deaf.contains(worker) { throw FoxClientError.disconnected }
    try note("tell \(worker) \(message)")
  }
  func saveSchedule(title: String, prompt: String, project: String, model: FoxModel, time: RepeatTime) async throws {
    try note("schedule \(prompt) | \(time.timeOfDay ?? "") \(time.weekdays ?? []) \(project)")
  }
  func forkResponse(chat: String, run: String, target: String) async throws { try note("fork \(run)") }
  func startGroup(_ lead: String, tasks: [GroupTask]) async throws {
    try note("group " + tasks.map { "\($0.task)@\($0.provider ?? "")" }.joined(separator: ","))
  }

  func chatFileNames(_ query: String, chat: String) async throws -> [String] { files(query, "chat") }
  func folderFileNames(_ query: String, folder: String) async throws -> [String] { files(query, folder) }
  private func files(_ query: String, _ place: String) -> [String] {
    calls.append("files \(place) \(query)")
    return ["Sources/Map/Legend.swift", "Sources/Map/LegendRow.swift", "Tests/LegendTests.swift"].filter {
      query.isEmpty || $0.localizedStandardContains(query)
    }
  }
}

@MainActor final class MessageBox {
  let window: NSWindow
  let workspace: Workspace
  let server = NoticeProbe()
  let chat: Conversation
  var state: (projects: [Project], chats: [Chat])

  init(_ preferences: Preferences = Preferences(), width: CGFloat = 1160, height: CGFloat = 780) throws {
    window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    workspace = try LookFixture.workspace(window, preferences, server: server)
    chat = try #require(workspace.focused)
    chat.noticeNow = { Self.now }
    state = LookFixture.chats()
    chat.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
      from: Data(#"{"branch":"map-legend","runtimeMode":"full-access"}"#.utf8))
    try agents()
    chat.acceptChatUpdate(.snapshot(LookFixture.full()))
    row { $0.status = .idle }
  }

  func agents(codex: String = "authenticated") throws {
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex","auth":{"status":"\(codex)"},
        "models":[{"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[{"id":"reasoningEffort","label":"Thinking","type":"select","currentValue":"medium","options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"},{"id":"xhigh","label":"Extra high"}]},
            {"id":"serviceTier","label":"Speed","type":"select","currentValue":"default","options":[{"id":"default","label":"Standard"},{"id":"fast","label":"Fast"}]}]}}]},
       {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude","auth":{"status":"authenticated"},
        "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]},
       {"status":"ready","instanceId":"cursor","driver":"cursor","displayName":"Cursor","auth":{"status":"authenticated"},
        "models":[{"slug":"auto","name":"Auto"}]}]
      """.utf8))
    show()
  }

  func row(_ edit: (inout Chat) throws -> Void) rethrows {
    try edit(&state.chats[0])
    show()
  }

  func show() {
    workspace.update(.init(projects: state.projects, chats: state.chats))
    chat.refresh()
    settle()
  }

  func type(_ text: String) {
    chat.editor.string = text
    chat.editor.didChangeText()
    settle()
  }

  func settle() {
    workspace.layoutSubtreeIfNeeded()
    chat.layoutSubtreeIfNeeded()
  }

  func press(_ title: String) throws {
    let button = try #require(chat.notice.buttons.first { $0.title == title }, "\(chat.notice.buttons.map(\.title))")
    button.run?()
  }

  func until(_ what: @MainActor () async -> Bool) async {
    for _ in 0..<200 where await !what() { try? await Task.sleep(for: .milliseconds(10)) }
  }

  static let now: Date = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: .now) ?? .now
  static let reset = now.addingTimeInterval(3600)
  static func limit(waiting: Bool = false) -> ChatLimit {
    ChatLimit(runID: "run", resetsAt: reset,
      retryTime: reset.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)), waiting: waiting)
  }
  static let clash = ChatClash(id: "clash", symbol: "total()", path: "Sources/total.ts",
    left: .init(threadIds: ["look-0"], title: "Fix the distance function", path: "Sources/total.ts",
      before: "export function total(rows) {\n  return sum(rows);\n}\n", after: "export function total(rows) {\n  return Math.abs(sum(rows));\n}\n"),
    right: .init(threadIds: ["other"], title: "Round invoices", path: "Sources/total.ts",
      before: "export function total(rows) {\n  return sum(rows);\n}\n", after: "export function total(rows) {\n  return Math.round(sum(rows));\n}\n"))
  static func share(_ text: String? = nil) -> GuestShare {
    GuestShare(id: "share", expiresAt: now.addingTimeInterval(3600).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true)),
      messages: text.map { [.init(id: "guest", text: $0)] } ?? [])
  }
}

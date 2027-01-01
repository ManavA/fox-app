import Foundation

public actor FixtureServer: FoxServer {
  private var state: ShellState
  private var history: [ChatID: [ChatMessage]] = [:]
  private var archived: [ChatID: Chat] = [:]
  private var shells: [UUID: AsyncThrowingStream<ShellState, Error>.Continuation] = [:]
  private var chats: [UUID: (ChatID, AsyncThrowingStream<ChatUpdate, Error>.Continuation)] = [:]

  private nonisolated let sample: Bool
  private let reportsResult: Bool

  init(project: SampleProject) {
    sample = true
    reportsResult = false
    state = project.shell
    history = project.history
  }

  public init(sample: Bool = false) {
    self.sample = sample
    reportsResult = sample
    if sample {
      let project = SampleProject()
      state = project.shell
      history = project.history
      return
    }
    let titles = [
      "Keep the map centred during zoom", "Release offline maps", "Tile cache",
      "Route planning", "Compass calibration", "Export GPX", "Search the star catalogue",
      "Night mode contrast",
    ]
    let now = Date()
    let rows = titles.enumerated().map { i, title in
      Chat(
        id: "chat-\(i)", projectID: i < 6 ? "trail" : "sky", title: title,
        status: ChatStatus.allCases[i % 4], updatedAt: now.addingTimeInterval(Double(-i * 600)),
        parentID: (2...5).contains(i) ? "chat-1" : nil)
    }
    state = ShellState(
      projects: [
        Project(id: "trail", name: "Trail Atlas", path: "~/Projects/trail-atlas"),
        Project(id: "sky", name: "Night Sky", path: "~/Projects/night-sky"),
      ], chats: rows,
      groups: [
        ChatGroup(id: rows[1].id, title: rows[1].title, workerIDs: rows[2...5].map(\.id))
      ])
    for row in rows {
      history[row.id] = [
        ChatMessage(id: row.id, role: .user, text: row.title, createdAt: row.updatedAt)
      ]
    }
    let choices: [ApprovalChoice] = [
      .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
      .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
    ]
    let prompt = "Run the compass calibration tests?"
    history[rows[4].id]?.append(
      .init(
        id: "approval", role: .question, text: prompt, createdAt: now,
        options: choices.map(\.label), requestID: "calibrate", state: .waiting,
        detail: .approval(
          prompt: prompt, command: "swift test --filter Calibration", choices: choices,
          decision: nil)))
    state.chats[1].unread = true
    var log = [ChatMessage]()
    func add(_ role: ChatMessage.Role, _ text: String, _ options: [String] = []) {
      let detail: RowDetail?
      switch role {
      case .tool: detail = .tool(input: text, output: nil, exitCode: nil)
      case .diff: detail = .diff(path: "MapCamera.swift", patch: text)
      default: detail = nil
      }
      log.append(
        ChatMessage(
          id: "item-\(log.count)", role: role, text: text,
          createdAt: now.addingTimeInterval(Double(log.count - 5006)), options: options,
          detail: detail))
    }
    for i in 1...1250 {
      add(.user, "Check the saved viewport for trail \(i) at zoom \(i % 16).")
      add(.tool, "swift test --filter ViewportTests/trail\(i)")
      add(
        .assistant, "The centre moved \(i % 7) pixels east on restore. The north edge stayed fixed."
      )
      add(.tool, "Recorded sample \(i) in viewport.csv")
    }
    add(.user, "Why does the map drift when I pinch? Keep the point beneath my fingers still.")
    log.append(
      .init(
        id: "thinking", role: .tool, text: "Check how the anchor moves during a pinch.",
        createdAt: now.addingTimeInterval(-5), detail: .thinking))
    add(.tool, "Read MapCamera.swift · lines 41–86")
    add(
      .assistant,
      "The camera scales about the origin. Translate to the pinch point first.\n\n```swift\nlet offset = (centre - anchor) * scale\ncentre = anchor + offset\n```"
    )
    add(
      .diff,
      "--- a/MapCamera.swift\n+++ b/MapCamera.swift\n@@ -51 +51 @@\n-centre *= scale\n+centre = anchor + (centre - anchor) * scale"
    )
    add(.tool, "swift test --filter MapCameraTests\n12 tests passed in 0.31 s")
    log[log.count - 1].detail = .tool(
      input: "swift test --filter MapCameraTests", output: "12 tests passed in 0.31 s", exitCode: 0)
    add(.question, "Where should keyboard zoom focus?", ["Map centre", "Pointer position"])
    log[log.count - 1].requestID = "focus"
    log[log.count - 1].state = .waiting
    log[log.count - 1].detail = .questions([
      .init(
        id: "where", text: log.last!.text,
        choices: log.last!.options.map { .init(label: $0, value: $0, description: nil) },
        allowsText: true, multiple: false)
    ])
    history[rows[0].id] = log
  }

  public nonisolated func connection() -> AsyncStream<ConnectionState> {
    AsyncStream {
      $0.yield(.ready(ServerInfo(name: sample ? "Sample project" : "Preview", version: "1.0")))
    }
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
    tabObservers[key] = nil
    chats[key] = nil
    shells[key] = nil
  }

  private var tabs: [TerminalInfo] = []
  private var tabObservers: [UUID: AsyncThrowingStream<[TerminalInfo], Error>.Continuation] = [:]
  public nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> {
    AsyncThrowingStream { c in Task { await watchTabs(c) } }
  }
  private func watchTabs(_ c: AsyncThrowingStream<[TerminalInfo], Error>.Continuation) {
    let key = UUID()
    tabObservers[key] = c
    c.yield(tabs)
    c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
  }
  public func providers() -> [Provider] {
    [
      .init(
        status: "ready", instanceId: "devReplay", driver: "devReplay", displayName: "Preview",
        models: [
          .init(
            slug: "multi-turn", name: "Replay",
            capabilities: .init(optionDescriptors: [
              .init(
                id: "effort", label: "Effort", type: "select", role: "reasoning",
                currentValue: .choice("low"),
                options: [.init(id: "low", label: "Low"), .init(id: "high", label: "High")]),
              .init(
                id: "fast", label: "Fast", type: "boolean", role: nil, currentValue: .toggle(false),
                options: nil),
            ]))
        ])
    ]
  }
  public func folders(_ partialPath: String) -> [ServerFolder] {
    state.projects.filter { $0.path.hasPrefix(partialPath) }.map {
      .init(name: $0.name, fullPath: $0.path)
    }
  }
  private func emit(_ id: String, _ row: ChatMessage) {
    for (key, stream) in chats.values where key == id { stream.yield(.upsert(row)) }
  }
  private func resolve(_ id: ChatID, _ request: String, _ decision: ApprovalDecision? = nil) throws
  {
    guard
      let index = history[id]?.firstIndex(where: { $0.requestID == request && $0.state == .waiting }
      ), var row = history[id]?[index]
    else { throw FoxClientError.rejected("Request") }
    if case .approval(let prompt, let command, let choices, _) = row.detail {
      guard let decision, choices.contains(where: { $0.decision == decision }) else {
        throw FoxClientError.rejected("Decision")
      }
      row.detail = .approval(prompt: prompt, command: command, choices: choices, decision: decision)
    } else if decision != nil {
      throw FoxClientError.rejected("Decision")
    }
    row.state = .completed
    history[id]?[index] = row
    emit(id, row)
  }
  public func send(_ command: FoxCommand) async throws {
    switch command {
    case .openTerminal(let ref, let cwd, _, _, _, let startIn, _, _):
      let source = tabs.first { $0.threadId == ref.chatID && $0.terminalId == startIn }
      tabs.removeAll { $0.ref == ref }
      tabs.append(
        .init(
          threadId: ref.chatID, terminalId: ref.terminalID, cwd: source?.cwd ?? cwd,
          label: ref.agent?.rawValue ?? "Shell", status: "running", hasRunningSubprocess: false))
      for c in tabObservers.values { c.yield(tabs) }
    case .closeTerminal(let ref):
      tabs.removeAll { $0.ref == ref }
      for c in tabObservers.values { c.yield(tabs) }
    case .interruptedTerminalCommand(let ref, _):
      guard let index = tabs.firstIndex(where: { $0.ref == ref }) else {
        throw FoxClientError.rejected("Terminal is unavailable.")
      }
      tabs[index].interruptedCommand = nil
      for c in tabObservers.values { c.yield(tabs) }
    case .renameTerminal(let ref, let name):
      guard let index = tabs.firstIndex(where: { $0.ref == ref }) else {
        throw FoxClientError.rejected("Terminal is unavailable.")
      }
      tabs[index] = tabs[index].withLabel(name ?? (ref.agent?.rawValue ?? "Shell"))
      for c in tabObservers.values { c.yield(tabs) }
    case .newProject(let id, let title, let path, _, _):
      state.projects.append(.init(id: id, name: title, path: path))
    case .selectModel(let id, let model):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { state.chats[i].model = model }
    case .markRead(let id, let read):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { state.chats[i].unread = !read }
    case .resume(let id, let run):
      if let i = state.chats.firstIndex(where: { $0.id == id }) {
        state.chats[i].interrupted = false
        state.chats[i].status = .working
        state.chats[i].activeRunID = run
      }
    case .delete(let id):
      state.chats.removeAll { $0.id == id }
      history[id] = nil
      archived[id] = nil
    case .implementPlan(let id, _, let markdown):
      try await send(.deliver(id, text: "PLEASE IMPLEMENT THIS PLAN:\n" + markdown))
      return
    case .deliver(let id, let text, let files, let mode, _, _):
      let queued: Bool
      if case .queue = mode { queued = true } else { queued = false }
      let run: String
      if case .steer(let target) = mode {
        guard state.chats.contains(where: { $0.id == id && $0.activeRunID == target }) else {
          throw FoxClientError.rejected("The run has ended.")
        }
        run = target
      } else {
        run = UUID().uuidString
      }
      let row = ChatMessage(
        id: UUID().uuidString, role: .user, text: text, createdAt: Date(), runID: run,
        state: queued ? .queued : sample ? .completed : .running, attachments: files)
      history[id, default: []].append(row)
      emit(id, row)
      if sample && !queued {
        let reply = ChatMessage(
          id: UUID().uuidString, role: .assistant,
          text:
            "This message stays in the sample. Open Pinch to zoom to review the patch, or split a chat with a terminal to see the test replay.",
          createdAt: Date())
        history[id]?.append(reply)
        emit(id, reply)
      }
    case .resumeQueue, .moveQueued, .joinQueued, .splitQueued: break
    case .changeQueued(let id, let run, let action):
      guard let i = history[id]?.firstIndex(where: { $0.runID == run && $0.state == .queued }),
        var row = history[id]?[i] else { throw FoxClientError.rejected("Queue") }
      row.state = action == .start ? .running : .cancelled
      history[id]?[i] = row
      emit(id, row)
    case .editQueued(let id, let run, _, _, _, _), .steerQueued(let id, let run, _):
      guard let i = history[id]?.firstIndex(where: { $0.runID == run && $0.state == .queued }),
        var row = history[id]?[i]
      else { throw FoxClientError.rejected("Queue") }
      if case .editQueued(_, _, let text, let expected, let files, let baseline) = command {
        guard expected.map({ $0 == row.text }) ?? true,
          baseline.map({ $0 == row.attachments.map(\.id) }) ?? true
        else { throw FoxClientError.rejected("The queued message changed.") }
        row.text = text
        if let files { row.attachments = files }
      } else {
        row.state = .running
      }
      history[id]?[i] = row
      emit(id, row)
    case .approve(let id, let request, let decision, _):
      try resolve(id, request, decision)
      if sample {
        if reportsResult {
          let result =
            decision == .accept
            ? "All four camera tests passed in the sample run." : "Skipped the sample test run."
          let row = ChatMessage(id: "result", role: .assistant, text: result, createdAt: Date())
          history[id]?.append(row)
          emit(id, row)
        }
        if let i = state.chats.firstIndex(where: { $0.id == id }) {
          state.chats[i].status = .done
          state.chats[i].pendingSummary = nil
        }
      } else {
        append(id, decision.rawValue)
      }
    case .undo(let id, _, _):
      if let i = history[id]?.lastIndex(where: { $0.role == .diff }),
        let row = history[id]?.remove(at: i)
      {
        for (key, c) in chats.values where key == id { c.yield(.remove(row.id)) }
      }
    case .firstMessage(let input):
      guard !state.chats.contains(where: { $0.id == input.threadId }) else { return }
      state.chats.append(
        Chat(id: input.threadId, projectID: input.projectId, title: input.title, status: .idle,
          updatedAt: Date(), model: input.modelSelection))
      try await send(.deliver(input.threadId, text: input.initialMessage.text,
        attachments: input.initialMessage.attachments))
      return
    case .newChat(let project, let id, let title):
      state.chats.append(
        Chat(id: id, projectID: project, title: title, status: .idle, updatedAt: Date()))
    case .message(let id, let text):
      append(id, text)
    case .respond(let id, let request, let answers), .respondWithFiles(let id, let request, let answers, _):
      try resolve(id, request)
      append(
        id,
        answers.values.flatMap { value -> [String] in
          switch value {
          case .text(let text): [text]
          case .choices(let list): list
          }
        }.sorted().joined(separator: ", "))
    case .dismissQuestion(let id, let request):
      try resolve(id, request)
    case .answer(let id, let request, let answers):
      try resolve(id, request)
      append(id, answers.values.sorted().joined(separator: ", "))
    case .rename(let id, let title):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { state.chats[i].title = title }
    case .stop(let id):
      if let i = state.chats.firstIndex(where: { $0.id == id }) { state.chats[i].status = .idle }
    case .archive(let id):
      if let i = state.chats.firstIndex(where: { $0.id == id }) {
        archived[id] = state.chats.remove(at: i)
      }
    case .unarchive(let id):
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
    FixtureTerminal(sample: sample)
  }
}

private final class FixtureTerminal: TerminalSession {
  let pair = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
  init(sample: Bool) {
    if sample {
      pair.continuation.yield(
        .snapshot(Data(SampleProject.replay.replacingOccurrences(of: "\n", with: "\r\n").utf8)))
      pair.continuation.yield(.title("Sample replay"))
      return
    }
    let prompt = "\u{1b}[36mtrail-atlas\u{1b}[0m $ "
    pair.continuation.yield(
      .snapshot(Data((prompt + "swift test\r\n\u{1b}[32m✓ 12 passed\u{1b}[0m\r\n" + prompt).utf8)))
    pair.continuation.yield(.title("Trail Atlas"))
  }
  func events() -> AsyncThrowingStream<TerminalEvent, Error> { pair.stream }
  func write(_ bytes: Data) async throws { pair.continuation.yield(.output(bytes)) }
  func resize(_ size: TerminalSize) async throws {}
  deinit { pair.continuation.finish() }
}

extension FixtureServer {
  // The interactive phone sample advances independently of the static benchmark fixture.
  func sampleReply(_ id: ChatID, text: String) async {
    guard let index = state.chats.firstIndex(where: { $0.id == id }) else { return }
    let run = UUID().uuidString
    state.chats[index].activeRunID = run
    state.chats[index].status = .working
    for stream in shells.values { stream.yield(state) }
    var reply = ChatMessage(
      id: run, role: .assistant, text: "", createdAt: Date(), streaming: true,
      runID: run, state: .running)
    history[id, default: []].append(reply)
    for word in text.split(separator: " ") {
      try? await Task.sleep(for: .milliseconds(110))
      guard let i = state.chats.firstIndex(where: { $0.id == id }),
        let j = history[id]?.lastIndex(where: { $0.id == run })
      else { return }
      if state.chats[i].activeRunID != run || state.chats[i].status != .working {
        reply.state = .interrupted
        break
      }
      reply.text += (reply.text.isEmpty ? "" : " ") + word
      history[id]?[j] = reply
      emit(id, reply)
    }
    guard let i = state.chats.firstIndex(where: { $0.id == id }),
      let j = history[id]?.lastIndex(where: { $0.id == run })
    else { return }
    reply.streaming = false
    if reply.state == .running { reply.state = .completed }
    history[id]?[j] = reply
    emit(id, reply)
    if state.chats[i].activeRunID == run {
      state.chats[i].activeRunID = nil
      state.chats[i].status = reply.state == .completed ? .done : .idle
      for stream in shells.values { stream.yield(state) }
    }
  }
}

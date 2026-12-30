#if !FOX_STORE
  import Foundation
  import FoxKit

  enum EngineReplayPhase: String {
    case start = "--check-replay-start"
    case reopen = "--check-replay-reopen"
  }

  private struct ReplayWorkspace: Codable {
    let environment, chat, project: String
    let pid: Int32
  }

  @MainActor func checkEngineReplay(_ phase: EngineReplayPhase) async throws {
    let env = ProcessInfo.processInfo.environment
    guard env["FOX_ENGINE_TEST"] == "1",
      let home = env["HOME"], let base = env["T3CODE_HOME"], let cwd = env["FOX_ENGINE_PROJECT"],
      base == home + "/profile", cwd == home + "/project"
    else { throw EngineCheckError.failed("A dedicated Replay test home is required.") }

    let marker = URL(filePath: home).appending(path: "replay-workspace.json")
    let saved: ReplayWorkspace? = phase == .reopen
      ? try JSONDecoder().decode(ReplayWorkspace.self, from: Data(contentsOf: marker)) : nil
    let engine = Engine()
    let host = try await engine.start(expectedID: saved?.environment)
    do {
      let model = FoxModel(instanceId: "devReplay", model: "showcase")
      let server = try RemoteServer(
        base: host.base, credential: host.credential, model: model,
        expectedEnvironmentID: host.environmentID)
      var connected = false
      for await state in server.connection() {
        try Task.checkCancellation()
        if case .ready = state { connected = true; break }
        if case .needsPairing = state { break }
        if case .failed = state { break }
      }
      guard connected else { throw EngineCheckError.failed("Replay host did not connect.") }

      if let saved {
        guard host.pid == saved.pid, !engine.ownsRunningHost, engine.mayStopHost else {
          throw EngineCheckError.failed("Reopen did not rejoin the original host.")
        }
        try await openReplayChat(server, chat: saved.chat, project: saved.project)
        var chat = server.chat(saved.chat).makeAsyncIterator()
        guard case .snapshot(let rows) = try await chat.next(),
          !rows.contains(where: { $0.role == .user && $0.text == replayPrompt })
        else { throw EngineCheckError.failed("The reopened chat still contains the rewound turn.") }
        try await engine.stop()
        let processes = try ["replay-agent.pid", "replay-shell.pid"].map { name in
          let file = URL(filePath: home).appending(path: name)
          guard let pid = Int32(try String(contentsOf: file, encoding: .utf8)) else {
            throw EngineCheckError.failed("A Replay child did not record its process ID.")
          }
          return pid
        } + [saved.pid]
        for _ in 0..<60 where processes.contains(where: { (try? ensureExited($0)) == nil }) {
          try await Task.sleep(for: .milliseconds(100))
        }
        for pid in processes { try ensureExited(pid) }
        print("Reopened the same chat and verified the host, Replay agent and terminal exited.")
        return
      }

      let project = UUID().uuidString.lowercased()
      let chat = UUID().uuidString.lowercased()
      try await server.send(.newProject(id: project, title: "Replay project", path: cwd))
      try await server.send(.newChat(projectID: project, id: chat, title: "Replay chat"))
      try await openReplayChat(server, chat: chat, project: project)
      print("Replay connected and opened a new chat.")
      fflush(nil)
      let prompt = try await approveReplay(server, chat: chat)
      print("Replay approval finished.")
      fflush(nil)
      try await echoReplay(server, chat: chat, cwd: cwd)
      print("Replay terminal echo finished.")
      fflush(nil)

      let file = "replay.txt"
      try Data("Packaged Replay\n".utf8).write(to: URL(filePath: cwd).appending(path: file))
      try await server.stagePath(file, in: cwd, branch: "sample", staged: true)
      guard try await server.stagedPaths(in: cwd, branch: "sample") == [file] else {
        throw EngineCheckError.failed("The Replay file was not staged.")
      }
      try Data("Unstaged edit\n".utf8).write(to: URL(filePath: cwd).appending(path: file))
      try await server.commitIndex(cwd, branch: "sample", paths: [file], message: "Add Replay sample")
      let patch = try await server.patch(cwd, path: file)
      guard patch.contains("-Packaged Replay"), patch.contains("+Unstaged edit"),
        try await server.stagedPaths(in: cwd, branch: "sample").isEmpty
      else { throw EngineCheckError.failed("The commit did not preserve the unstaged edit.") }

      let target = try await server.inspectRewind(chat: chat, message: prompt)
      try await server.rewindChat(chat, to: target, restoreFiles: false)
      try await waitForRewind(server, chat: chat, prompt: prompt)
      let state = ReplayWorkspace(
        environment: host.environmentID, chat: chat, project: project, pid: host.pid)
      try JSONEncoder().encode(state).write(to: marker, options: .atomic)
      engine.detach()
      print("Verified project, chat, approval, terminal echo, stage, commit, rewind and Keep working.")
    } catch {
      try await engine.stop()
      throw error
    }
  }

  private let replayPrompt = "Add a clamp function and run the tests."

  @MainActor private func openReplayChat(
    _ server: RemoteServer, chat: String, project: String
  ) async throws {
    for try await state in server.shell() {
      try Task.checkCancellation()
      guard state.projects.contains(where: { $0.id == project }),
        state.chats.contains(where: { $0.id == chat }) else { continue }
      var tabs = Tabs()
      tabs.open(chat)
      guard tabs.active == chat, tabs.layout?.leaves == [.chat(chat)] else {
        throw EngineCheckError.failed("The chat did not open in the workspace.")
      }
      return
    }
    throw EngineCheckError.failed("The project and chat were missing from the workspace.")
  }

  private func approveReplay(_ server: RemoteServer, chat: String) async throws -> String {
    var updates = server.chat(chat).makeAsyncIterator()
    _ = try await updates.next()
    try await server.send(.message(chat, text: replayPrompt))
    var prompt: String?
    var approved = false
    while let update = try await updates.next() {
      try Task.checkCancellation()
      guard case .upsert(let row) = update else { continue }
      if row.role == .user { prompt = row.id }
      if case .approval = row.detail, !approved, let request = row.requestID {
        try await server.send(.approve(chat, requestID: request, decision: .accept))
        approved = true
      }
      if approved, row.role == .assistant, !row.streaming, row.text.contains("Done"),
        let prompt
      {
        for try await state in server.shell() {
          try Task.checkCancellation()
          if state.chats.first(where: { $0.id == chat })?.status == .done { return prompt }
        }
      }
    }
    throw EngineCheckError.failed("Replay did not complete the approval turn.")
  }

  private func echoReplay(_ server: RemoteServer, chat: String, cwd: String) async throws {
    let ref = TerminalRef(chatID: chat, terminalID: "proof-shell")
    let size = TerminalSize(cols: 80, rows: 24)
    try await server.send(.openTerminal(ref, cwd: cwd, size: size))
    let terminal = server.terminal(ref, size: size)
    var events = terminal.events().makeAsyncIterator()
    _ = try await events.next()
    try await terminal.write(Data("printf '%s%s\\n' FOX_ TERMINAL_OK; exit 0\r".utf8))
    var output = Data()
    while let event = try await events.next() {
      try Task.checkCancellation()
      switch event {
      case .output(let data), .snapshot(let data): output.append(data)
      case .exit(0):
        if String(decoding: output, as: UTF8.self).contains("FOX_TERMINAL_OK") { return }
        throw EngineCheckError.failed("Terminal exited without the expected echo.")
      case .exit: throw EngineCheckError.failed("The Replay terminal failed.")
      case .title: break
      }
    }
    throw EngineCheckError.failed("The Replay terminal closed before the echo.")
  }

  private func waitForRewind(_ server: RemoteServer, chat: String, prompt: String) async throws {
    for try await update in server.chat(chat) {
      try Task.checkCancellation()
      switch update {
      case .snapshot(let rows) where !rows.contains(where: { $0.id == prompt }): return
      case .remove(let id) where id == prompt: return
      default: break
      }
    }
    throw EngineCheckError.failed("The Replay prompt remained after rewind.")
  }
#endif

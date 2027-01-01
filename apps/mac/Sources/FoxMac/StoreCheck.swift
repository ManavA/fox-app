#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor func checkStore() async throws {
    let launcher = Launcher()
    launcher.showWelcome()
    launcher.main.contentView?.layoutSubtreeIfNeeded()
    launcher.sample(hidden: true)
    guard let app = launcher.app else { throw CheckFailure("The sample did not start") }
    let workspace = app.workspace
    for await state in workspace.server.connection() { app.connection(state); break }
    var shell = workspace.server.shell().makeAsyncIterator()
    guard let state = try await shell.next() else { throw FoxClientError.disconnected }
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    guard state.groups.count == 1, state.groups.first?.workerIDs.count == 2,
      workspace.primary?.files.isHidden == true
    else { throw CheckFailure("Workers of the sample") }
    workspace.inspectChanges()
    guard let changes = workspace.inspector else { throw CheckFailure("Changes did not open") }
    await changes.loadTask?.value
    await changes.previewTask?.value
    let files = changes.inlineDiff.files.map(\.path)
    files.forEach(changes.loadInlinePatch)
    for task in changes.inlineTasks.values { await task.value }
    changes.inlineDiff.layoutSubtreeIfNeeded()
    guard files.count == 2,
      changes.inlineDiff.patches.values.contains(where: { $0.contains("center = anchor") })
    else { throw CheckFailure("Changes: \(files.count) files, \(changes.inlineDiff.patches.count) patches") }
    workspace.inspectDatabase()
    guard let database = workspace.inspector else { throw CheckFailure("FoxDB did not open") }
    await database.loadTask?.value
    guard database.status.stringValue == NativeStrings.text("Saved decisions") else { throw CheckFailure("FoxDB: " + database.status.stringValue) }
    database.dismiss()
    try await workspace.server.send(.approve("chat-0", requestID: "verify", decision: .accept))
    workspace.showPanel(.terminal("chat-0", "sample"))
    workspace.layoutSubtreeIfNeeded()
    guard !launcher.main.isVisible, workspace.leaves.count == 2,
      let next = try await shell.next(), next.chats.first?.status == .done
    else { throw CheckFailure("Approval and split: \(workspace.leaves.count) panes") }
    try checkInterface(app)
    print("Hidden sample, workers, Changes, FoxDB, approval and split passed")
  }

  #if FOX_STORE_ENGINE
    /// Starts the packaged engine inside the sandbox and talks to it as the window does.
    @MainActor func checkStoreEngine(signIn: Bool = true) async throws {
      let access = FolderAccess.shared
      access.restore()
      let engine = Engine()
      let host = try await engine.start()
      do {
        let server = try RemoteServer(base: host.base, credential: host.credential,
          model: FoxModel(instanceId: "codex", model: "default"), expectedEnvironmentID: host.environmentID)
        for await state in server.connection() {
          if case .ready = state { break }
          if case .failed(let reason) = state { throw CheckFailure("Engine session: " + reason) }
        }
        let codex = Task {
          for try await agents in server.setupAgents() {
            if let found = agents.first(where: { $0.id == "codex" }), found.installed { return found.version ?? "unknown" }
          }
          throw CheckFailure("Codex was not found")
        }
        let limit = Task { try await Task.sleep(for: .seconds(40)); codex.cancel() }
        print("Engine ready, Codex \(try await codex.value), \(access.folders.count) open folders")
        limit.cancel()
        if signIn {
        let answer = try await server.startAgentSignIn("codex", method: "chatgpt")
          var link = answer.interaction?.url
          for try await next in server.agentSignInStates("codex") where link == nil {
            link = next.interaction?.url
            if link != nil || next.phase == "failed" { break }
          }
          guard link?.hasPrefix("https://auth.openai.com/") == true else { throw CheckFailure("No sign-in page") }
          print("Sign-in page ready")
        } else {
        let settings = try await server.projectSettingsRequest("server.getSettings", [:])
        guard let mode = settings["defaultRuntimeMode"]?.string else { throw CheckFailure("No default permissions") }
        print("New chat permissions: \(mode)")
        let status = try await server.projectSettingsRequest("foxdb.status", [:])
        guard status["selection"]?["source"]?.string == "bundled", status["fox"]?.bool == true,
          status["foxd"]?.bool == true else { throw CheckFailure("FoxDB bundled programs were unavailable") }
        _ = try await server.projectSettingsRequest("foxdb.update", [:])
        print("Bundled FoxDB and Repair passed inside the App Sandbox")
        let resources = Bundle.main.resourceURL!
        let command = Process()
        let output = Pipe()
        command.executableURL = resources.appending(path: "engine/cli/fox-app")
        command.arguments = ["plan", "--help"]
        command.standardOutput = output
        command.standardError = output
        command.currentDirectoryURL = URL(filePath: NSHomeDirectory())
        try command.run()
        let words = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        command.waitUntilExit()
        guard command.terminationStatus == 0, words.contains("plan") else { throw CheckFailure("Bundled plan help did not run") }
        print("Bundled fox-app plan help passed inside the App Sandbox")
        print("Git found: \(Engine.hasGit(Engine.sandboxPath(resources.appending(path: "engine/bin").path)))")
      }
      if let folder = access.folders.first {
          let project = try await server.registerDraftProject(UUID().uuidString, title: "Check", path: folder.path)
          print("Project \(project.name) registered")
        }
      } catch {
        try? await engine.stop()
        throw error
      }
      try await engine.stop()
      guard !engine.ownsRunningHost, !engine.serverRuns else { throw CheckFailure("The engine stayed") }
    }
  #endif
#endif

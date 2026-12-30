#if !FOX_STORE
  import AppKit
  import Darwin
  import FoxKit

  private enum EngineCheckError: LocalizedError {
    case failed(String)
    var errorDescription: String? {
      switch self { case .failed(let message): message }
    }
  }

  @MainActor func checkEngine(_ began: ContinuousClock.Instant) async throws {
    let env = ProcessInfo.processInfo.environment
    guard env["FOX_ENGINE_TEST"] == "1",
      let home = env["HOME"], let base = env["T3CODE_HOME"],
      let project = env["FOX_ENGINE_PROJECT"],
      base.hasPrefix(home + "/"), project.hasPrefix(home + "/")
    else { throw EngineCheckError.failed("A dedicated engine test home is required.") }

    let engine = Engine()
    let model = FoxModel(instanceId: "engineFake", model: "echo")
    let projectID = UUID().uuidString.lowercased()
    let chatID = UUID().uuidString.lowercased()
    let answer = "Packaged Fox received the fake agent’s reply."
    let clock = ContinuousClock()
    func connect(_ host: Engine.Host) throws -> RemoteServer {
      try RemoteServer(
        base: host.base, credential: host.credential, model: model,
        expectedEnvironmentID: host.environmentID)
    }
    let host = try await engine.start()
    let server = try connect(host)
    do {
      var ready = false
      for await state in server.connection() {
        if case .ready = state {
          ready = true
          break
        }
        if case .failed = state { break }
        if case .needsPairing = state { break }
      }
      guard ready else { throw EngineCheckError.failed("Automatic local pairing failed.") }
      print("Engine ready in \(began.duration(to: clock.now))")
      fflush(nil)
      try await checkSetupSession(server, base: host.base)
      let second = Engine()
      let joined = try await second.start(expectedID: host.environmentID)
      guard joined.pid == host.pid, !second.ownsRunningHost else {
        throw EngineCheckError.failed("A second launcher did not reuse the existing engine.")
      }
      let attached = try connect(joined)
      var attachedReady = false
      for await state in attached.connection() {
        if case .ready = state {
          attachedReady = true
          break
        }
        if case .failed = state { break }
        if case .needsPairing = state { break }
      }
      guard attachedReady else {
        throw EngineCheckError.failed("The existing engine rejected pairing.")
      }
      try await server.send(.newProject(id: projectID, title: "Disposable project", path: project))
      try await server.send(.newChat(projectID: projectID, id: chatID, title: "Disposable chat"))
      try await server.send(.message(chatID, text: "Say hello from the fake agent."))
      var received = false
      for try await update in server.chat(chatID) {
        let messages: [ChatMessage]
        switch update {
        case .snapshot(let snapshot): messages = snapshot
        case .upsert(let message): messages = [message]
        case .remove: continue
        }
        if messages.contains(where: { $0.role == .assistant && $0.text == answer && !$0.streaming })
        {
          received = true
          break
        }
        if messages.contains(where: { $0.role == .system && !$0.text.isEmpty }) {
          throw EngineCheckError.failed("The fake agent turn reported a system error.")
        }
      }
      guard received else { throw EngineCheckError.failed("The fake agent’s reply was missing.") }
      try await engine.stop()
      try ensureExited(host.pid)
      let fm = FileManager.default
      if let data = fm.contents(atPath: home + "/fake-agent.pid"),
        let pid = Int32(String(decoding: data, as: UTF8.self))
      {
        try ensureExited(pid)
      } else {
        throw EngineCheckError.failed("The fake agent did not record its test process ID.")
      }

      let clone = URL(filePath: home).appending(path: "copy/userdata")
      try fm.createDirectory(at: clone, withIntermediateDirectories: true)
      try fm.copyItem(
        at: URL(filePath: base).appending(path: "userdata/statev2.sqlite"),
        to: clone.appending(path: "statev2.sqlite"))
      var copyEnv = env
      copyEnv["T3CODE_HOME"] = clone.deletingLastPathComponent().path
      let copy = Engine(environment: copyEnv)
      let copied = try await copy.start()
      do {
        let reopened = try connect(copied)
        var found = false
        for try await update in reopened.chat(chatID) {
          if case .snapshot(let messages) = update {
            found = messages.contains { $0.role == .assistant && $0.text == answer }
            break
          }
        }
        guard found else { throw EngineCheckError.failed("Copied chat history is missing.") }
        let reattached = Engine(environment: copyEnv)
        _ = try await reattached.start(expectedID: copied.environmentID)
        guard reattached.mayStopHost, !reattached.ownsRunningHost else {
          throw EngineCheckError.failed("A reattached native engine could not be stopped.")
        }
        try await reattached.stop()
        for _ in 0..<40 where copy.ownsRunningHost {
          try await Task.sleep(for: .milliseconds(50))
        }
        try ensureExited(copied.pid)
      } catch {
        try await copy.stop()
        throw error
      }
      print("Verified one engine, fake-agent reply, copied chat history and clean shutdown.")
    } catch {
      try await engine.stop()
      throw error
    }
  }

  private func checkSetupSession(_ server: RemoteServer, base: URL) async throws {
    let cookies = try await EngineSetup.browserCookies(server: server, base: base)
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    var request = URLRequest(url: base.appending(path: "api/auth/session"), timeoutInterval: 3)
    request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: cookies)
    let (body, response) = try await session.data(for: request)
    struct BrowserSession: Decodable { let authenticated: Bool }
    guard (response as? HTTPURLResponse)?.statusCode == 200,
      try JSONDecoder().decode(BrowserSession.self, from: body).authenticated
    else { throw EngineCheckError.failed("The local setup browser session wasn’t authenticated.") }
    print("Verified the authenticated agent setup browser session.")
  }

  private func ensureExited(_ pid: Int32) throws {
    guard pid > 1 else { throw EngineCheckError.failed("Invalid child process ID.") }
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.size
    var mib = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size == 0 else {
      throw EngineCheckError.failed("A process from the bundle stayed running.")
    }
  }
#endif

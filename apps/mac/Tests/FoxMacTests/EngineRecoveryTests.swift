#if !FOX_STORE
  import AppKit
  import CryptoKit
  import FoxKit
  import Testing

  @testable import FoxKit
  @testable import FoxMac

  private let packaged = ProcessInfo.processInfo.environment["FOX_ENGINE_RESOURCES"]

  private final class HiddenWindow: NSWindow {
    override func makeKeyAndOrderFront(_ sender: Any?) {}
    override func orderFront(_ sender: Any?) {}
  }

  private actor MemoryKeys: WorkspaceKeyStore {
    private let key = SymmetricKey(size: .bits256)
    func load(base: URL, environmentID: String) async throws -> Data? { nil }
    func save(_ value: Data?, base: URL, environmentID: String) async throws {}
    func workspaceKey(_ destination: Destination) async throws -> SymmetricKey { key }
  }

  private let agent = """
    import { createInterface } from "node:readline";
    import { randomUUID } from "node:crypto";
    const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
    for await (const line of createInterface({ input: process.stdin })) {
      const { method, id } = JSON.parse(line);
      if (id === undefined || method === "session/prompt") continue;
      let result = {};
      if (method === "initialize") {
        result = { protocolVersion: 1, authMethods: [], agentInfo: { name: "engine-fake", version: "1" } };
      } else if (method === "session/new") {
        result = { sessionId: randomUUID(),
          models: { currentModelId: "echo", availableModels: [{ modelId: "echo", name: "Echo" }] } };
      }
      send({ id, result });
    }
    """

  @MainActor private func wait(_ what: String, seconds: Int = 60, _ test: () -> Bool) async throws {
    let clock = ContinuousClock()
    let end = clock.now + .seconds(seconds)
    while !test() {
      guard clock.now < end else { throw CheckFailure("No result in \(seconds) s: \(what)") }
      try await Task.sleep(for: .milliseconds(25))
    }
  }

  private func listener(on port: Int) throws -> Int32 {
    let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    var yes: Int32 = 1
    setsockopt(socket, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = UInt16(port).bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard bound == 0, listen(socket, 1) == 0 else { throw CheckFailure("The port is not free: \(errno)") }
    return socket
  }

  @Test(.enabled(if: packaged != nil)) @MainActor func aServerThatEndsIsStartedAgain() async throws {
    _ = NSApplication.shared
    let files = FileManager.default
    let home = files.temporaryDirectory.resolvingSymlinksInPath().appending(path: "fox-recovery-\(UUID().uuidString)")
    let resources = URL(filePath: try #require(packaged))
    for name in ["profile/userdata", "trail-map", "tmp"] {
      try files.createDirectory(at: home.appending(path: name), withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700])
    }
    try agent.write(to: home.appending(path: "agent.mjs"), atomically: true, encoding: .utf8)
    let settings: [String: Any] = ["providerInstances": ["engineFake": [
      "driver": "acpRegistry", "displayName": "Fake agent", "config": [
        "source": "local", "commandPath": resources.appending(path: "engine/bin/node").path,
        "commandArgs": [home.appending(path: "agent.mjs").path],
      ],
    ]]]
    try JSONSerialization.data(withJSONObject: settings).write(to: home.appending(path: "profile/userdata/settings.json"))
    let environment = [
      "HOME": home.path, "TMPDIR": home.appending(path: "tmp").path, "SHELL": "/bin/sh",
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "T3CODE_HOME": home.appending(path: "profile").path,
      "FOXDB_HOME": home.appending(path: "foxdb").path, "FOX_ENGINE_TEST": "1", "T3CODE_NO_BROWSER": "1",
      "T3CODE_TELEMETRY_ENABLED": "false", "DO_NOT_TRACK": "1",
    ]
    let defaults = UserDefaults.standard
    let kept = defaults.data(forKey: "destination")
    let setup = defaults.object(forKey: "nativeFirstRun")
    defaults.set("complete", forKey: "nativeFirstRun")
    let first = Engine(resources: resources, environment: environment)
    let launcher = Launcher(store: MemoryKeys(), window: HiddenWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
      styleMask: [.titled], backing: .buffered, defer: false))
    launcher.main.isReleasedWhenClosed = false
    launcher.engine = Engine(resources: resources, environment: environment)
    launcher.watchEngine()
    var failure: (any Error)?
    do {
      let host = try await first.start()
      let model = FoxModel(instanceId: "engineFake", model: "echo")
      let remote = try RemoteServer(base: host.base, credential: host.credential, model: model,
        expectedEnvironmentID: host.environmentID)
      for await state in remote.connection() { if case .ready = state { break } }
      let project = UUID().uuidString.lowercased(), chat = UUID().uuidString.lowercased()
      try await remote.send(.newProject(id: project, title: "trail-map", path: home.appending(path: "trail-map").path))
      try await remote.send(.newChat(projectID: project, id: chat, title: "Plan the route"))

      launcher.connect(local: true)
      func connected() -> Bool { launcher.app?.workspace.connected == true && launcher.app?.workspace.shell.stale == false
        && launcher.app?.workspace.shell.chats.isEmpty == false }
      try await wait("first connection", connected)
      #expect(launcher.localHost?.pid == host.pid)
      #expect(!launcher.engine.ownsRunningHost)

      func end(_ name: String) async throws {
        let old = try #require(launcher.localHost)
        let clock = ContinuousClock()
        let start = clock.now
        kill(old.pid, SIGKILL)
        try await wait(name + ": the end is seen") { launcher.app?.workspace.connectionNotice.isEmpty == false }
        let seen = start.duration(to: clock.now)
        try await wait(name + ": connected again") { launcher.localHost?.pid != old.pid && connected() }
        print(name, "seen after", seen, "connected after", start.duration(to: clock.now))
        #expect(launcher.main.contentView is Workspace)
        #expect(launcher.app?.workspace.warning == "")
        launcher.recovery.reset()
      }
      try await end("idle, taken over")

      let server = try #require(launcher.app?.workspace.server as? RemoteServer)
      try await server.send(.message(chat, text: "Look at the north side."))
      try await wait("the agent works") {
        launcher.app?.workspace.shell.chats.first { $0.id == chat }?.status == .working
      }
      try await end("agent works")

      let again = try #require(launcher.app?.workspace.server)
      let output = Task { for try await _ in again.terminal(.init(chatID: chat, terminalID: "term-1"),
        size: .init(cols: 80, rows: 24)).events() { return true }; return false }
      #expect(try await output.value)
      try await end("terminal open")

      let port = try #require(launcher.localHost?.base.port)
      let old = try #require(launcher.localHost)
      launcher.engine.onExit = nil
      kill(old.pid, SIGKILL)
      try await wait("the server ended") { kill(old.pid, 0) != 0 }
      let taken = try listener(on: port)
      launcher.watchEngine()
      launcher.restartEngine()
      try await wait("another port") { launcher.localHost?.pid != old.pid && connected() }
      close(taken)
      #expect(launcher.localHost?.base.port != port)
      launcher.recovery.reset()

      for _ in 0..<2 {
        let old = try #require(launcher.localHost)
        kill(old.pid, SIGKILL)
        try await wait("a new server") { launcher.localHost?.pid != old.pid && connected() }
      }
      kill(try #require(launcher.localHost?.pid), SIGKILL)
      try await wait("the message after three ends") {
        launcher.app?.workspace.warning == "Fox’s server stopped three times in a minute."
      }
      let workspace = try #require(launcher.app?.workspace)
      #expect(workspace.notice.actions.map(\.title) == ["Start again", "Show log"])
      workspace.notice.actions.first?.run?()
      try await wait("Start again", connected)
    } catch { failure = error }
    launcher.engine.onExit = nil
    launcher.task?.cancel()
    try? await launcher.engine.stop()
    try? await first.stop()
    launcher.app?.main.close()
    defaults.set(kept, forKey: "destination")
    defaults.set(setup, forKey: "nativeFirstRun")
    if let failure { throw failure }
  }

  @Test(.enabled(if: packaged != nil)) @MainActor func anotherDataFolderOpensWithItsOwnData() async throws {
    _ = NSApplication.shared
    let files = FileManager.default
    let home = URL(filePath: ProcessInfo.processInfo.environment["FOX_ENGINE_HOME"] ?? NSTemporaryDirectory())
      .resolvingSymlinksInPath().appending(path: "fox-folder-\(UUID().uuidString)")
    let resources = URL(filePath: try #require(packaged))
    try files.createDirectory(at: home.appending(path: "tmp"), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    defer { try? files.removeItem(at: home) }
    let environment = [
      "HOME": home.path, "TMPDIR": home.appending(path: "tmp").path, "SHELL": "/bin/sh",
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "T3CODE_HOME": home.appending(path: "profile").path,
      "FOXDB_HOME": home.appending(path: "foxdb").path, "FOX_ENGINE_TEST": "1", "T3CODE_NO_BROWSER": "1",
      "T3CODE_TELEMETRY_ENABLED": "false", "DO_NOT_TRACK": "1",
    ]
    let defaults = UserDefaults.standard
    let kept = defaults.data(forKey: "destination")
    let setup = defaults.object(forKey: "nativeFirstRun")
    defaults.set("complete", forKey: "nativeFirstRun")
    defaults.removeObject(forKey: "destination")
    let launcher = Launcher(store: MemoryKeys(), window: HiddenWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
      styleMask: [.titled], backing: .buffered, defer: false))
    launcher.main.isReleasedWhenClosed = false
    launcher.engine = Engine(resources: resources, environment: environment)
    let notice = NativeStrings.text("Fox opened a different data folder than last time. It shows the chats and settings of this folder.")
    func opened() -> Bool { launcher.app?.workspace.connected == true && launcher.app?.workspace.hasShell == true }
    func close() async throws {
      launcher.showWelcome()
      try await launcher.engine.stop()
    }
    var failure: (any Error)?
    do {
      launcher.connect(local: true)
      try await wait("first start", opened)
      let first = try #require(launcher.saved)
      #expect(launcher.app?.workspace.warning == "")
      try await close()
      try files.removeItem(at: home.appending(path: "profile"))

      launcher.connect(local: true, previous: first)
      try await wait("start with a new folder") { opened() || launcher.welcome.showLog }
      #expect(launcher.welcome.showLog == false, "\(launcher.welcome.note.stringValue)")
      try await wait("the notice", seconds: 5) { launcher.app?.workspace.warning == notice }
      let second = try #require(launcher.saved)
      #expect(second.local && second.environmentID != first.environmentID)
      try await close()

      launcher.connect(local: true, previous: second)
      try await wait("start again", opened)
      try await Task.sleep(for: .milliseconds(300))
      #expect(launcher.saved?.environmentID == second.environmentID && launcher.app?.workspace.warning == "")
    } catch { failure = error }
    launcher.task?.cancel()
    launcher.showWelcome()
    try? await launcher.engine.stop()
    defaults.set(kept, forKey: "destination")
    defaults.set(setup, forKey: "nativeFirstRun")
    if let failure { throw failure }
  }
#endif

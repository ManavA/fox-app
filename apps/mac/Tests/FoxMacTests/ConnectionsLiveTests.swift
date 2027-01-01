import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Devices that pair with a real server with empty data. FOX_REAL_PHONE names the client of an older phone app.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_REAL_PHONE"] != nil))
@MainActor struct ConnectionsLiveTests {
  private func wait(_ what: String, seconds: Double = 30, _ met: () async -> Bool) async throws {
    for _ in 0..<Int(seconds * 10) {
      if await met() { return }
      try await Task.sleep(for: .milliseconds(100))
    }
    Issue.record("Waited in vain: \(what)")
  }

  @Test(.timeLimit(.minutes(3))) func aDeviceIsNamedOnceAndCanBeRemoved() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let environment = ProcessInfo.processInfo.environment
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-connections-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var running = [Process]()
    defer {
      for process in running where process.isRunning { process.terminate(); process.waitUntilExit() }
      try? FileManager.default.removeItem(at: folder)
    }
    let host = Process(), output = Pipe()
    host.executableURL = URL(filePath: try #require(environment["FOX_SETUP_TEST_NODE"]))
    host.arguments = [try #require(environment["FOX_REAL_SERVER"]), "--host", "127.0.0.1", "--port", "47917"]
    host.currentDirectoryURL = folder
    host.environment = [
      "PATH": "/usr/bin:/bin", "HOME": folder.path, "TMPDIR": folder.path, "SHELL": "/bin/sh",
      "CODEX_HOME": folder.path, "FOXDB_HOME": folder.appending(path: "db").path,
      "T3CODE_HOME": folder.appending(path: "server").path, "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
    ]
    host.standardOutput = output
    host.standardError = FileHandle.nullDevice
    try host.run()
    running.append(host)
    var found: URL?
    for try await line in output.fileHandleForReading.bytes.lines {
      guard let range = line.range(of: "pairingUrl: ") else { continue }
      found = URL(string: String(line[range.upperBound...]))
      break
    }
    let link = try #require(found), base = try #require(URL(string: "/", relativeTo: link)?.absoluteURL)
    let server = try RemoteServer(pairingLink: link, model: FoxModel(instanceId: "codex", model: "default"))
    let suite = "FoxConnectionsLive." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let app = Application(server: server, destination: Destination(base: base, environmentID: "live", local: true), defaults: defaults)
    app.connections.isInFront = { true }
    app.start(hidden: true)
    let following = Task { for await state in server.connection() { app.connection(state) } }
    defer { following.cancel(); app.main.close() }
    try await wait("the first list") { app.connections.online }
    #expect(app.connections.devices.allSatisfy(\.current) && app.connections.isEmpty)

    func pair() async throws -> Process {
      let code = try await server.phoneCode(at: base, for: nil), phone = Process()
      phone.executableURL = URL(filePath: try #require(environment["FOX_REAL_PHONE"]))
      phone.arguments = [code.url.absoluteString]
      phone.standardOutput = FileHandle.nullDevice
      phone.standardError = FileHandle.nullDevice
      try phone.run()
      running.append(phone)
      return phone
    }
    let w = app.workspace
    let phone = try await pair()
    try await wait("the note, with no sheet open") { w.deviceNote == "Your phone is connected" }
    let device = try #require(app.connections.others.first)
    #expect(device.kind == .phone && device.route == .computer && app.connections.count == 1)
    w.showDeviceNote("")

    // A new start of the app knows it already, and names only what joins while it was closed.
    let later = Connections(app)
    later.isInFront = { true }
    later.follow(server)
    try await wait("the list after a restart") { later.online }
    #expect(w.deviceNote.isEmpty && later.count == 1)

    let started = Date()
    phone.terminate()
    phone.waitUntilExit()
    try await wait("the phone that is off") { app.connections.count == 0 }
    let seen = try #require(app.connections.others.first?.lastConnected)
    #expect(seen.timeIntervalSince(started) > -2 && app.connections.others.first?.route == nil)
    #expect(w.deviceNote.isEmpty)

    let second = try await pair()
    try await wait("the second phone") { app.connections.count == 1 && app.connections.others.count == 2 }
    w.showDeviceNote("")
    let settings = Settings(w)
    settings.frame = NSRect(x: 0, y: 0, width: 1080, height: 760)
    let window = SheetWindow(settings)
    settings.select(.computers)
    let other = try #require(app.connections.others.first)
    settings.hostState.open.insert(Settings.connectionFold(other.id))
    settings.redrawHostPage()
    let remove = try #require(lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel()?.hasPrefix("Remove ") == true })
    remove.performClick(nil)
    #expect(window.texts.contains { $0.hasPrefix("Remove Phone, ") && $0.contains("Paired ") })
    try window.press("Remove")
    try await wait("the removal") { app.connections.others.map(\.id) == [device.id] && app.connections.count == 0 }
    try await wait("the page after the removal") {
      !lookViews(settings).contains { ($0 as? NSButton)?.accessibilityLabel()?.hasPrefix("Remove ") == true }
    }
    #expect(app.connections.online && w.connected)
    second.terminate()
  }
}

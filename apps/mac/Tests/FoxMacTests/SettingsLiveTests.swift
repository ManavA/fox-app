import AppKit
import Foundation
import Testing

@testable import FoxKit
@testable import FoxMac

/// One real server with empty data. FOX_REAL_SERVER names the built server.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_REAL_SERVER"] != nil))
@MainActor struct SettingsLiveTests {
  private func texts(_ view: NSView) -> [String] {
    ((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.flatMap(texts)
  }

  @Test func shortcutsCanBeChangedWithTheRunningServer() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let environment = ProcessInfo.processInfo.environment
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-live-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let process = Process()
    defer {
      if process.isRunning { process.terminate(); process.waitUntilExit() }
      try? FileManager.default.removeItem(at: folder)
    }
    process.executableURL = URL(filePath: try #require(environment["FOX_SETUP_TEST_NODE"]))
    process.arguments = [try #require(environment["FOX_REAL_SERVER"]), "--host", "127.0.0.1", "--port", "47913"]
    process.currentDirectoryURL = folder
    process.environment = [
      "PATH": "/usr/bin:/bin", "HOME": folder.path, "TMPDIR": folder.path, "SHELL": "/bin/sh",
      "CODEX_HOME": folder.path, "FOXDB_HOME": folder.appending(path: "db").path,
      "T3CODE_HOME": folder.appending(path: "server").path, "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
    ]
    let output = Pipe()
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    try process.run()
    var link: URL?
    for try await line in output.fileHandleForReading.bytes.lines {
      guard let range = line.range(of: "pairingUrl: ") else { continue }
      link = URL(string: String(line[range.upperBound...]))
      break
    }
    let address = try #require(link)
    let server = try RemoteServer(pairingLink: address, model: FoxModel(instanceId: "codex", model: "default"))
    let suite = "FoxSettingsLive." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    let app = Application(server: server, destination: Destination(base: try #require(URL(string: "/", relativeTo: address)?.absoluteURL), environmentID: "live", local: true),
      defaults: defaults)
    app.start(hidden: true)
    let following = Task { for await state in server.connection() { app.connection(state) } }
    defer {
      following.cancel()
      app.main.close()
      defaults.removePersistentDomain(forName: suite)
    }
    let settings = Settings(app.workspace)
    settings.frame = NSRect(x: 0, y: 0, width: 1080, height: 760)
    settings.select(.keyboard)
    for _ in 0..<200 where !app.workspace.connected || app.workspace.sharedKeybindings == nil {
      try await Task.sleep(for: .milliseconds(100))
    }
    #expect(app.workspace.connected && app.workspace.sharedKeybindings != nil)
    settings.render()
    settings.layoutSubtreeIfNeeded()
    let shown = texts(settings)
    #expect(shown.contains("Open in editor"))
    #expect(!shown.contains { $0.contains("to change shortcuts") || $0.contains("cannot change them") })
  }
}

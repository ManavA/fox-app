import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// One race with two real agents on an own server with empty data. FOX_REAL_SERVER names the built server.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_REAL_RACE"] != nil))
@MainActor struct RealRaceTests {
  private struct Late: Error { let what: String }

  private func sh(_ command: String, in folder: URL) throws -> String {
    let process = Process(), pipe = Pipe()
    process.executableURL = URL(filePath: "/bin/sh")
    process.arguments = ["-c", command]
    process.currentDirectoryURL = folder
    process.standardOutput = pipe
    process.standardError = pipe
    try process.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func wait(_ what: String, seconds: Double = 60, _ met: () throws -> Bool) async throws {
    let end = Date.now.addingTimeInterval(seconds)
    while try !met() {
      guard Date.now < end else { throw Late(what: what) }
      try await Task.sleep(for: .milliseconds(200))
    }
  }

  @Test(.timeLimit(.minutes(8))) func startFinishKeepTakeOut() async throws {
    let env = ProcessInfo.processInfo.environment
    let folder = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appending(path: "fox-race-" + UUID().uuidString)
    let work = folder.appending(path: "trail-map")
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = "export function distance(a, b) {\n  return a - b;\n}\n"
    try source.write(to: work.appending(path: "distance.js"), atomically: true, encoding: .utf8)
    try """
      import assert from "node:assert/strict";
      import { test } from "node:test";
      import { distance } from "./distance.js";
      test("both directions", () => { assert.equal(distance(3, 8), 5); assert.equal(distance(8, 3), 5); });
      """.write(to: work.appending(path: "distance.test.js"), atomically: true, encoding: .utf8)
    try #"{"name":"trail-map","type":"module","private":true,"scripts":{"test":"node --test"}}"#
      .write(to: work.appending(path: "package.json"), atomically: true, encoding: .utf8)
    _ = try sh("git init -q -b main . && git config user.name Sample && git config user.email sample@example.com && git add -A && git commit -qm Start", in: work)
    let before = try sh("git rev-parse HEAD^{tree}", in: work)

    let server = Process(), output = Pipe()
    server.executableURL = URL(filePath: try #require(env["FOX_SETUP_TEST_NODE"]))
    server.arguments = [try #require(env["FOX_REAL_SERVER"]), "--host", "127.0.0.1", "--port", env["FOX_REAL_PORT"] ?? "15894",
      "--auto-bootstrap-project-from-cwd", work.path]
    server.currentDirectoryURL = work
    server.environment = ["PATH": env["PATH"] ?? "", "HOME": folder.path, "TMPDIR": folder.path, "SHELL": "/bin/sh",
      "CODEX_HOME": env["FOX_REAL_CODEX"] ?? "", "FOXDB_HOME": folder.appending(path: "db").path,
      "T3CODE_HOME": folder.appending(path: "server").path, "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false"]
    server.standardOutput = output
    server.standardError = FileHandle.nullDevice
    try server.run()
    defer { if server.isRunning { server.terminate(); server.waitUntilExit() } }
    var link: URL?
    for try await line in output.fileHandleForReading.bytes.lines {
      if let range = line.range(of: "pairingUrl: ") { link = URL(string: String(line[range.upperBound...])); break }
    }
    let remote = try RemoteServer(pairingLink: try #require(link), model: FoxModel(instanceId: "codex", model: "default"))
    var info: ServerInfo?
    for await state in remote.connection() { if case .ready(let ready) = state { info = ready; break } }

    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1203, height: 800),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let suite = "fox-real-race-" + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let app = Application(server: remote, live: true, window: window, defaults: defaults)
    defer { window.close() }
    let workspace = app.workspace
    app.connection(.ready(try #require(info)))
    let shell = Task { for try await state in remote.shell() { workspace.update(state) } }
    defer { shell.cancel() }
    try await wait("project") { !workspace.shell.projects.isEmpty }
    let project = try #require(workspace.shell.projects.first)

    var codex: Provider?
    for _ in 0..<60 where codex == nil {
      codex = try await remote.providers().first { $0.driver == "codex" && $0.acceptsMessages && !$0.models.isEmpty }
      if codex == nil { try await Task.sleep(for: .seconds(1)) }
    }
    let provider = try #require(codex)
    workspace.providers = [provider]
    let sols = provider.models.filter { $0.slug.contains("sol") }
    print("race models", sols.map(\.slug))
    let racers = [try #require(sols.first), sols.count > 1 ? sols[1] : sols[0]]
    let chat = UUID().uuidString.lowercased()
    let model = FoxModel(instanceId: provider.instanceId, model: racers[0].slug)
    let first = FirstMessage(commandID: UUID().uuidString, chat: chat, project: project.id, model: model,
      permission: "auto-accept-edits", workspace: .init(worktree: false, branch: nil), messageID: UUID().uuidString,
      text: "In distance.js, make distance(a, b) never negative. Do not change the test. Do not commit. Run npm test once, then stop.", attachments: [])
    try await remote.startDraftRace(DraftRaceLaunch(first, agents: racers.map {
      DraftRaceAgent(instanceId: provider.instanceId, model: $0.slug, effort: $0.raceEffort(FoxModel(instanceId: provider.instanceId,
        model: $0.slug, options: $0.options.first { $0.role == "reasoning" || $0.id.lowercased().contains("effort") }.map { [.init($0.id, .choice("low"))] } ?? [])))
    }))
    try await wait("chat") { workspace.shell.chats.contains { $0.id == chat } }
    workspace.open(chat)
    let view = try #require(workspace.focused)
    func shot(_ name: String) throws {
      guard let path = env["FOX_READING_PICTURES"] else { return }
      workspace.layoutSubtreeIfNeeded()
      let rep = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
      workspace.cacheDisplay(in: workspace.bounds, to: rep)
      try #require(rep.representation(using: .png, properties: [:])).write(to: URL(filePath: path).appending(path: "real-race-\(name).png"))
    }
    try await wait("card") { !view.transcript.raceCards.isEmpty }
    let card = try #require(view.transcript.raceCards.values.first)
    try await wait("a racer at work") { card.board.rows.contains { $0.state == .working } }
    try shot("1-running")
    try await wait("the finish", seconds: 300) {
      card.board.finished && card.group.workers.filter { $0.state == "done" }.allSatisfy { card.group.race?.results?[$0.workerId] != nil }
    }
    print("race rows", card.board.rows.map { "\($0.title) | \($0.line) | \($0.badge ?? "-") | \($0.mark) | keep \($0.canKeep)" })
    try shot("2-finished")
    let copies = try sh("git worktree list --porcelain | grep '^worktree' | cut -d' ' -f2-", in: work).split(separator: "\n").map(String.init)
    print("race copies", copies.count - 1)

    let winner = try #require(card.board.rows.first { $0.suggested } ?? card.board.rows.first { $0.canKeep })
    var asked = 0
    card.askToKeep = { _, others, run in asked = others; run() }
    card.keep(winner.id)
    try await wait("keep") { !card.busy && (card.board.kept != nil || card.problem != nil) }
    #expect(card.problem == nil)
    #expect(asked == 1)
    try shot("3-kept")
    let kept = try sh("git diff --stat && node --test 2>&1 | grep -E '^(# |ℹ )(pass|fail)'", in: work)
    print("race kept", kept)
    #expect(try String(contentsOf: work.appending(path: "distance.js"), encoding: .utf8) != source)
    let left = copies.dropFirst().filter { FileManager.default.fileExists(atPath: $0) }
    print("race copies after keep", left.count)

    try "My own note\n".write(to: work.appending(path: "note.txt"), atomically: true, encoding: .utf8)
    card.undo()
    try await wait("refusal") { !card.busy }
    print("race undo with own edit:", card.problem ?? "no problem")
    #expect(card.problem == "Files changed since you kept this. Taking the change out would overwrite your work.")
    #expect(try sh("cat note.txt", in: work) == "My own note")
    try shot("4-own-edit")
    try FileManager.default.removeItem(at: work.appending(path: "note.txt"))

    card.undo()
    try await wait("undo") { !card.busy && (card.board.undone || card.problem != nil) }
    #expect(card.problem == nil)
    #expect(try sh("git status --porcelain", in: work) == "")
    #expect(try sh("git add -A && git write-tree", in: work) == before)
    let after = copies.dropFirst().filter { FileManager.default.fileExists(atPath: $0) }
    print("race copies after taking out", after.count, "rows", card.board.rows.map { "\($0.title) keep \($0.canKeep)" })
    #expect(after == left)
    try shot("5-taken-out")
  }
}

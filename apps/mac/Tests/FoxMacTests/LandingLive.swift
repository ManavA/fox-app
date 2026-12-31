#if !FOX_STORE
import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Lands real work through Fox's own server. The remote is a bare folder beside the repository.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_LANDING_LIVE"] == "1"))
@MainActor struct LandingLive {
  private struct Failed: Error, CustomStringConvertible { let description: String }

  @discardableResult private func git(_ folder: URL, _ words: String...) throws -> String {
    let process = Process(), pipe = Pipe()
    process.executableURL = URL(filePath: "/usr/bin/git")
    process.arguments = ["-C", folder.path] + words
    process.environment = ["PATH": "/usr/bin:/bin", "HOME": folder.deletingLastPathComponent().path, "GIT_CONFIG_NOSYSTEM": "1"]
    process.standardOutput = pipe
    process.standardError = pipe
    try process.run()
    let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { throw Failed(description: words.joined(separator: " ") + ": " + output) }
    return output.trimmingCharacters(in: .whitespacesAndNewlines)
  }
  private func write(_ folder: URL, _ name: String, _ text: String) throws {
    try Data(text.utf8).write(to: folder.appending(path: name))
  }
  private func read(_ folder: URL, _ name: String) throws -> String {
    try String(contentsOf: folder.appending(path: name), encoding: .utf8)
  }

  private func serve(_ home: URL, _ project: URL, _ body: @MainActor (URL) async throws -> Void) async throws {
    let mac = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let port = Int.random(in: 42_000...48_000), base = "http://127.0.0.1:\(port)"
    let process = Process(), pipe = Pipe()
    process.currentDirectoryURL = mac.deletingLastPathComponent().deletingLastPathComponent()
    process.executableURL = URL(filePath: "/usr/bin/env")
    process.arguments = ["node", "apps/server/src/bin.ts", "--host", "127.0.0.1", "--port", String(port), "--dev-url", base,
      "--auto-bootstrap-project-from-cwd", project.path]
    process.environment = [
      "PATH": ProcessInfo.processInfo.environment["PATH"] ?? "", "HOME": home.path, "TMPDIR": home.path, "SHELL": "/bin/sh",
      "T3CODE_HOME": home.appending(path: "server").path, "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
      "GIT_CONFIG_NOSYSTEM": "1",
    ]
    process.standardOutput = pipe
    let log = home.appending(path: "server.log")
    FileManager.default.createFile(atPath: log.path, contents: nil)
    process.standardError = try FileHandle(forWritingTo: log)
    try process.run()
    defer {
      if process.isRunning { process.terminate() }
      process.waitUntilExit()
    }
    for try await line in pipe.fileHandleForReading.bytes.lines {
      guard let range = line.range(of: "pairingUrl: ") else { continue }
      let link = try #require(URL(string: String(line[range.upperBound...])))
      try await body(link)
      return
    }
    throw Failed(description: "The server ended: " + ((try? String(contentsOf: log, encoding: .utf8)) ?? "").suffix(2_000))
  }

  private func until(_ what: String, _ check: @MainActor () -> Bool) async throws {
    for _ in 0..<1_500 where !check() { try await Task.sleep(for: .milliseconds(20)) }
    guard check() else { throw Failed(description: "Never happened: " + what) }
  }
  private func step(_ panel: Inspector) -> String {
    if case .ready(_, _, let step, _) = panel.bar.show { step } else { "" }
  }
  private func done(_ panel: Inspector) -> String? {
    if case .done(let words, _, _) = panel.bar.show { words } else { nil }
  }
  /// Presses the bar and waits for the answer.
  private func press(_ panel: Inspector, _ step: Landing.Step? = nil) async throws -> String {
    if let step { panel.land(step) } else { panel.bar.act?() }
    if case .question(_, let choices) = panel.bar.show { choices[1].run() }
    try await until("the step starts") { panel.landingState.task != nil }
    try await until("the step ends") { panel.landingState.task == nil }
    try await until("an answer") { self.done(panel) != nil || panel.bar.failure != nil }
    return done(panel) ?? "FAILED " + (panel.bar.failure?.short ?? "")
  }
  private func again(_ panel: Inspector) async {
    panel.landingState.fade?.cancel()
    panel.landingState.fade = nil
    panel.landingState.failure = nil
    await panel.refreshQuietly()
    panel.updateBar()
  }

  @Test(.timeLimit(.minutes(5))) func savesAndCleansUpThroughTheServer() async throws {
    let home = FileManager.default.temporaryDirectory.appending(path: "fox-landing-" + UUID().uuidString).resolvingSymlinksInPath()
    let project = home.appending(path: "trail-map")
    try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: home) }
    try write(home, ".gitconfig", "[user]\n\tname = Test\n\temail = test@example.com\n")
    try git(project, "init", "-b", "main")
    try write(project, "legend.txt", "one\n")
    try git(project, "add", ".")
    try git(project, "commit", "-m", "Start")
    try await serve(home, project) { link in
      let model = FoxModel(instanceId: "devReplay", model: "multi-turn")
      let server = try RemoteServer(pairingLink: link, model: model)
      var shell = server.shell().makeAsyncIterator()
      var state = try #require(try await shell.next())
      while state.projects.isEmpty { state = try #require(try await shell.next()) }
      let owner = try #require(state.projects.first)
      let copy = URL(filePath: try await server.createWorktree(project.path, "main", newRef: "legend"))
      try await server.startChat(project: owner.id, id: "copy", model: model, mode: "approval-required", branch: "legend", path: copy.path)
      while !state.chats.contains(where: { $0.id == "copy" }) { state = try #require(try await shell.next()) }

      let file = try await server.editableFile("legend.txt", chat: "copy")
      #expect(file == EditableFile(text: "one\n"))
      #expect(try await server.saveFile("legend.txt", chat: "copy", text: "two \u{e9}\n", over: file.text) == .saved)
      #expect(try read(copy, "legend.txt") == "two \u{e9}\n")
      try write(copy, "legend.txt", "theirs\n")
      #expect(try await server.saveFile("legend.txt", chat: "copy", text: "mine\n", over: "two \u{e9}\n") == .changedOnDisk)
      #expect(try read(copy, "legend.txt") == "theirs\n")
      #expect(try await server.editableFile("gone.txt", chat: "copy").exists == false)

      func clean(_ head: String, _ chats: [String], deleting: String? = nil) async throws -> GitCleanUp {
        try await server.page("git.cleanUp", ["deleteLocalFiles": deleting.map(JSONValue.string) ?? .string(""), "cwd": .string(project.path), "branch": .string("legend"), "baseBranch": .string("main"),
          "mergedHead": .string(head), "folder": .string(copy.path), "chats": .array(chats.map(JSONValue.string))])
      }
      let start = try git(copy, "rev-parse", "HEAD")
      #expect(try await clean(start, ["copy"]).kept == "uncommitted")
      try git(copy, "commit", "-am", "Name the legend")
      let head = try git(copy, "rev-parse", "HEAD")
      #expect(try await clean(start, ["copy"]).kept == "unmerged")
      #expect(try await clean(head, []).kept == "shared")
      try write(project, ".git/info/exclude", "local-notes.txt\n")
      try write(copy, "local-notes.txt", "only here\n")
      let local = try await clean(head, ["copy"])
      #expect(local.kept == "local" && local.localFiles?.files == ["local-notes.txt"])
      #expect(try read(copy, "local-notes.txt") == "only here\n")
      let done = try await clean(head, ["copy"], deleting: local.localFiles?.revision)
      #expect(done.commit == head && done.folder && done.kept == nil)
      #expect(!FileManager.default.fileExists(atPath: copy.path))
      #expect(try git(project, "branch", "--list", "legend").isEmpty)
      try await server.write("git.undoCleanUp", ["cwd": .string(project.path), "branch": .string("legend"), "commit": .string(head), "upstream": .null])
      #expect(try git(project, "rev-parse", "legend") == head)
      #expect(!FileManager.default.fileExists(atPath: copy.path))
      try await server.send(.deliver("copy", text: "Go on"))
      try await until("the folder copy is back") { (try? read(copy, "legend.txt")) == "theirs\n" }
      #expect(try git(copy, "branch", "--show-current") == "legend")
      #expect(try git(copy, "rev-parse", "HEAD") == head)
      #expect(try git(copy, "status", "--porcelain").isEmpty)
    }
  }

  @Test(.timeLimit(.minutes(5))) func landsThroughTheServer() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let home = FileManager.default.temporaryDirectory.appending(path: "fox-landing-" + UUID().uuidString).resolvingSymlinksInPath()
    let project = home.appending(path: "trail-map"), remote = home.appending(path: "remote.git"), other = home.appending(path: "other")
    try FileManager.default.createDirectory(at: project, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: remote, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: home) }
    try write(home, ".gitconfig", "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n")
    try git(remote, "init", "--bare", "-b", "main")
    try git(project, "init", "-b", "main")
    try write(project, "legend.txt", "old\n")
    try write(project, "map.txt", "one\n")
    try git(project, "add", ".")
    try git(project, "commit", "-m", "Start")
    try git(project, "remote", "add", "origin", remote.path)
    try git(project, "push", "-u", "origin", "main")
    try git(home, "clone", remote.path, other.path)

    try await serve(home, project) { link in
      let server = try RemoteServer(pairingLink: link, model: FoxModel(instanceId: "devReplay", model: "multi-turn"))
      var shell = server.shell().makeAsyncIterator()
      var state = try #require(try await shell.next())
      while state.projects.isEmpty { state = try #require(try await shell.next()) }
      let owner = try #require(state.projects.first)
      let model = FoxModel(instanceId: "devReplay", model: "multi-turn")
      let copy = URL(filePath: try await server.createWorktree(project.path, "main", newRef: "legend"))
      try await server.startChat(project: owner.id, id: "lead", model: model, mode: "approval-required", branch: nil, path: nil)
      try await server.startChat(project: owner.id, id: "copy", model: model, mode: "approval-required", branch: "legend", path: copy.path)
      while !Set(["lead", "copy"]).isSubset(of: Set(state.chats.map(\.id))) { state = try #require(try await shell.next()) }

      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800), styleMask: .borderless,
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let app = Application(server: server, live: false, window: window)
      defer { window.close() }
      let w = app.workspace
      w.permissions = ["source-control:write", "filesystem:read"]
      w.update(state)
      @MainActor func open(_ chat: String) async throws -> Inspector {
        _ = w.tabs.open(chat)
        w.displayTab()
        w.inspectChanges()
        let panel = try #require(w.inspector)
        panel.setScope(.uncommitted)
        await panel.forceLoadScope?.value
        await panel.previewTask?.value
        try await until("the branch is known") { panel.checkoutStatus != nil }
        await again(panel)
        return panel
      }

      try write(project, "legend.txt", "new\n")
      let hook = project.appending(path: ".git/hooks/pre-commit")
      try Data("#!/bin/sh\necho 'legend.txt:1 is not sorted' >&2\nexit 1\n".utf8).write(to: hook)
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hook.path)
      let lead = try await open("lead")
      let start = try git(project, "rev-parse", "HEAD")
      lead.bar.message = "Name the legend"
      let refused = try await press(lead, .git(.commit))
      print("LIVE hook:", refused.replacingOccurrences(of: "\n", with: " | "))
      #expect(refused.hasPrefix("FAILED") && refused.contains("legend.txt:1 is not sorted"))
      #expect(lead.bar.message == "Name the legend")
      #expect(try git(project, "rev-parse", "HEAD") == start)

      try FileManager.default.removeItem(at: hook)
      await again(lead)
      let committed = try await press(lead, .git(.commit))
      print("LIVE commit:", committed)
      #expect(try git(project, "log", "-1", "--format=%s") == "Name the legend")
      #expect(try git(project, "status", "--porcelain") == "")

      await again(lead)
      print("LIVE next step:", step(lead))
      let pushed = try await press(lead, .git(.push))
      print("LIVE push:", pushed)
      #expect(try git(remote, "rev-parse", "main") == git(project, "rev-parse", "HEAD"))

      try git(other, "pull")
      try write(other, "map.txt", "two\n")
      try git(other, "commit", "-am", "Move the map")
      try git(other, "push")
      try git(project, "fetch")
      await again(lead)
      try await until("behind is seen") { lead.checkoutStatus?.behindCount == 1 }
      print("LIVE behind step:", step(lead))
      #expect(step(lead) == "Pull")
      print("LIVE pull:", try await press(lead))
      #expect(try read(project, "map.txt") == "two\n")

      try write(project, "map.txt", "unwanted\n")
      await again(lead)
      lead.discard("map.txt")
      try await until("discard ends") { self.done(lead) != nil || lead.bar.failure != nil }
      print("LIVE discard:", done(lead) ?? lead.bar.failure?.full ?? "")
      #expect(try read(project, "map.txt") == "two\n")
      guard case .done(_, _, let bringBack?) = lead.bar.show else { throw Failed(description: "No undo") }
      bringBack()
      try await until("the undo starts") { lead.landingState.task != nil }
      try await until("the undo ends") { lead.landingState.task == nil }
      print("LIVE discard undo:", done(lead) ?? lead.bar.failure?.full ?? "")
      #expect(try read(project, "map.txt") == "unwanted\n")
      try git(project, "checkout", "--", "map.txt")

      let side = try await open("copy")
      try write(copy, "color.txt", "green\n")
      await again(side)
      try await until("the copy offers the project") { side.landingState.projectFolder != nil }
      #expect(side.landing.map { $0.main == .addToProject || $0.others.contains(.addToProject) } == true)
      let before = try git(project, "rev-parse", "HEAD")
      side.bar.message = "Color the legend"
      let added = try await press(side, .addToProject)
      print("LIVE add:", added)
      #expect(added == "Added 1 file to main")
      #expect(try read(project, "color.txt") == "green\n")
      guard case .done(_, _, let undo?) = side.bar.show else { throw Failed(description: "No undo") }
      undo()
      try await until("undo starts") { side.landingState.task != nil }
      try await until("undo ends") { side.landingState.task == nil }
      print("LIVE undo:", done(side) ?? side.bar.failure?.full ?? "")
      #expect(try git(project, "rev-parse", "HEAD") == before)
      #expect(!FileManager.default.fileExists(atPath: project.appending(path: "color.txt").path))

      try write(project, "legend.txt", "mine\n")
      try git(project, "commit", "-am", "My legend")
      try write(copy, "legend.txt", "theirs\n")
      await again(side)
      side.bar.message = "Their legend"
      let head = try git(project, "rev-parse", "HEAD")
      let clash = try await press(side, .addToProject)
      print("LIVE conflict:", clash.replacingOccurrences(of: "\n", with: " | "), "|", side.bar.failure?.help?.title ?? "")
      #expect(clash.hasPrefix("FAILED") && clash.contains("legend.txt"))
      #expect(side.bar.failure?.help?.title == "Let the agent resolve it")
      #expect(try git(project, "rev-parse", "HEAD") == head)
      #expect(try git(project, "status", "--porcelain") == "")
    }
  }
}
#endif

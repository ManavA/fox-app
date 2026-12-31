import AppKit
import Foundation
import FoxKit
import FoxTerm
import TestShell
import Testing

@testable import FoxMac

#if os(macOS)
  import Darwin

  private func availablePort() throws -> Int {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { throw FoxClientError.disconnected }
    defer { close(fd) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var length = socklen_t(address.sin_len)
    let ok = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, length) == 0 && getsockname(fd, $0, &length) == 0
      }
    }
    let port = Int(UInt16(bigEndian: address.sin_port))
    guard ok, port > 15300 else { throw FoxClientError.invalidEndpoint }
    return port
  }

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_MAC_LIVE"] == "1"),
    .timeLimit(.minutes(1)))
  @MainActor func liveReplay() async throws {
    try await withReplayServer(exercise)
  }

  #if !FOX_STORE
    @Test(
      .enabled(if: ProcessInfo.processInfo.environment["FOX_SETTINGS_REPLAY"] == "1"),
      .timeLimit(.minutes(1)))
    @MainActor func settingsReplayWithoutTerminals() async throws {
      try await withReplayServer(exerciseSettings)
    }
  #endif

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_DAILY_REPLAY"] == "1"),
    .timeLimit(.minutes(1)))
  @MainActor func dailyProjectSearchWithoutTerminals() async throws {
    try await withReplayServer(prepareTerminal: false) { pairing, folder in
      let path = "Trail Notes.swift"
      try Data("let viewport = 12\n".utf8).write(to: folder.appending(path: path))
      let model = FoxModel(instanceId: "devReplay", model: "showcase")
      let server = try RemoteServer(pairingLink: pairing, model: model, store: MemoryStore())
      var shell = server.shell().makeAsyncIterator()
      _ = try #require(try await shell.next())
      let project = UUID().uuidString
      let id = UUID().uuidString
      try await server.send(.newProject(id: project, title: "Daily project", path: folder.path))
      try await server.send(.newChat(projectID: project, id: id, title: "Trail preview"))
      let app = Application(server: server, live: false)
      let workspace = app.workspace
      while let state = try await shell.next() {
        if state.chats.contains(where: { $0.id == id }) { workspace.update(state); break }
      }
      workspace.open(id)
      #expect(try await server.resumableRun(in: id) == nil)
      app.installMenus()
      let menu = try #require(NSApp.mainMenu)
      let chat = try #require(workspace.focused)
      chat.editor.string = "Review @Trail"
      chat.editor.setSelectedRange(NSRange(location: 13, length: 0))
      chat.editor.didChangeText()
      await chat.suggestionTask?.value
      #expect(chat.suggestions.values.contains("@" + path))
      let capture = ProcessInfo.processInfo.environment["FOX_DAILY_SEARCH_PICTURES"]
      @MainActor func picture(_ name: String) throws {
        guard let capture else { return }
        let folder = URL(filePath: capture)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        workspace.layoutSubtreeIfNeeded()
        let image = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
        workspace.cacheDisplay(in: workspace.bounds, to: image)
        try #require(image.representation(using: .png, properties: [:])).write(
          to: folder.appending(path: name + ".png"))
      }
      try picture("15-file-suggestion")
      chat.editor.keyDown(with: try pressKey("\t", code: 48, flags: [], in: app.main))
      #expect(chat.editor.attributedString().containsAttachments(in: NSRange(
        location: 0, length: chat.editor.attributedString().length)))
      #expect(chat.editor.promptText.contains("](./Trail%20Notes.swift)"))

      #expect(menu.performKeyEquivalent(with: try pressKey("p", code: 35, flags: .command, in: app.main)))
      let files = try #require(workspace.palette)
      files.field.stringValue = "Trail"
      files.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
      await files.searchTask?.value
      #expect(files.choices.map(\.title).contains(path))
      try picture("16-find-file")

      #expect(menu.performKeyEquivalent(with: try pressKey("F", code: 3, flags: [.command, .shift], in: app.main)))
      let search = try #require(workspace.palette)
      search.field.stringValue = "viewport"
      search.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
      await search.searchTask?.value
      #expect(search.choices.contains { $0.title.contains("Trail Notes.swift:1") })
      try picture("17-search-project")
      search.performSelection()
      let panel = try #require(workspace.inspector)
      let preview = try #require(panel.files)
      await preview.load?.value
      await preview.preview?.value
      let source = try #require(preview.subviews.compactMap {
        ($0 as? NSScrollView)?.documentView as? NSTextView
      }.first { $0.accessibilityLabel() == "Source preview" })
      #expect(source.string.contains("let viewport"))
      try picture("18-project-file-preview")
    }
  }

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_NEW_PROJECT_REPLAY"] == "1"),
    .timeLimit(.minutes(1)))
  @MainActor func aNewProjectAndItsFirstMessage() async throws {
    try await withReplayServer(prepareTerminal: false) { pairing, root in
      let model = FoxModel(instanceId: "devReplay", model: "default")
      let server = try RemoteServer(pairingLink: pairing, model: model, store: MemoryStore())
      var shell = server.shell().makeAsyncIterator()
      let workspace = Workspace(server, Preferences(), Tabs(), live: false)
      workspace.frame = NSRect(x: 0, y: 0, width: 900, height: 700)
      workspace.update(try #require(try await shell.next()))
      workspace.connected = true
      workspace.permissions = ["orchestration:operate"]
      workspace.providers = try await server.providers()
      workspace.newChat()
      let chat = try #require(workspace.focused)
      chat.replaceComposerPrompt("Add a clamp function and run the tests.")
      chat.draft.selection = model
      chat.showNewProject(named: "Bakery")
      let form = try #require(chat.draftFloatingMenu?.controller as? DraftNewProject)
      for _ in 0..<500 where form.place.folder == nil { try await Task.sleep(for: .milliseconds(10)) }
      await form.submit()?.value
      #expect(form.problem.stringValue.isEmpty)
      let project = try #require(chat.draftProject)
      #expect(project.name == "Bakery")
      #expect(FileManager.default.fileExists(atPath: project.path + "/.git/HEAD"))
      #expect(try await server.newProjectPlace().canChange)
      let shelf = root.appending(path: "shelf")
      try FileManager.default.createDirectory(at: shelf, withIntermediateDirectories: true)
      _ = try await server.createPaletteProject(named: "Bakery", parent: shelf.path, exact: true)
      #expect(FileManager.default.fileExists(atPath: shelf.path + "/bakery/.git/HEAD"))
      let refusal = await #expect(throws: (any Error).self) {
        try await server.createPaletteProject(named: "Bakery", parent: shelf.path, exact: true)
      }
      #expect(refusal?.localizedDescription == "There is already a folder named bakery here.")
      #expect(chat.draft.text == "Add a clamp function and run the tests." && chat.draft.selection == model)
      try #require(chat.send.isEnabled)
      chat.send.performClick(nil)
      var started = false
      while !started, let state = try await shell.next() {
        workspace.update(state)
        started = state.chats.contains { $0.projectID == project.id }
      }
      let id = try #require(workspace.shell.chats.first { $0.projectID == project.id }?.id)
      search: for try await update in server.chat(id) {
        let rows: [ChatMessage]
        switch update {
        case .snapshot(let all): rows = all
        case .upsert(let row): rows = [row]
        case .remove: continue
        }
        if rows.contains(where: { $0.role == .user && $0.text.contains("clamp function") }) { break search }
      }
    }
  }

  @MainActor private func withReplayServer(
    prepareTerminal: Bool = true, _ body: @MainActor (URL, URL) async throws -> Void
  ) async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let mac = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let tmp = FileManager.default.temporaryDirectory.appending(
      path: "fox-replay-" + UUID().uuidString)
    let work = tmp.appending(path: "work")
    try FileManager.default.createDirectory(
      at: tmp.appending(path: "sample"), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let port = try availablePort()
    let base = "http://127.0.0.1:\(port)"
    let process = Process()
    let root = mac.deletingLastPathComponent().deletingLastPathComponent()
    process.currentDirectoryURL = prepareTerminal ? root : work
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    let entry = ProcessInfo.processInfo.environment["FOX_SERVER_ENTRY"] ?? "apps/server/src/bin.ts"
    let serverEntry = URL(fileURLWithPath: entry, relativeTo: root).standardizedFileURL.path
    process.arguments = [
      "node", serverEntry,
      "--host", "127.0.0.1", "--port", String(port),
      "--dev-url", base,
    ]
    var environment = [
      "PATH": ProcessInfo.processInfo.environment["PATH"] ?? "",
      "GIT_AUTHOR_NAME": "Replay", "GIT_AUTHOR_EMAIL": "test@example.invalid",
      "GIT_COMMITTER_NAME": "Replay", "GIT_COMMITTER_EMAIL": "test@example.invalid",
      "HOME": tmp.path, "TMPDIR": tmp.path, "SHELL": "/bin/sh",
      "T3CODE_HOME": tmp.appending(path: "server").path,
      "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
    ]
    if !prepareTerminal { environment["GIT_OPTIONAL_LOCKS"] = "0" }
    if prepareTerminal {
      process.arguments?.append(contentsOf: ["--auto-bootstrap-project-from-cwd", work.path])
      let shellScript = tmp.appending(path: "replay-shell")
      try Data("#!/bin/sh\nexport PS1='work $ '\nexec /bin/sh -i\n".utf8).write(to: shellScript)
      try FileManager.default.setAttributes(
        [.posixPermissions: 0o700], ofItemAtPath: shellScript.path)
      environment["T3CODE_TERMINAL_SHELL"] = shellScript.path
    }
    process.environment = environment
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    try process.run()
    defer {
      if process.isRunning { process.terminate() }
      process.waitUntilExit()
    }
    for try await line in pipe.fileHandleForReading.bytes.lines {
      guard let range = line.range(of: "pairingUrl: ") else { continue }
      let raw = String(line[range.upperBound...])
      guard raw.hasPrefix(base + "/pair#token="), let link = URL(string: raw) else {
        throw FoxClientError.invalidEndpoint
      }
      #if FOX_STORE
        var wrapped = URLComponents(string: "fox-app://pair")!
        wrapped.queryItems = [.init(name: "pairingUrl", value: link.absoluteString)]
        let target = try storeLink(try #require(wrapped.string))
        try #require(target == link)
      #else
        let target = link
      #endif
      try await body(target, tmp.appending(path: "sample"))
      return
    }
    throw FoxClientError.disconnected
  }

  #if !FOX_STORE
    @MainActor private func exerciseSettings(_ pairing: URL, _ folder: URL) async throws {
      let model = FoxModel(instanceId: "devReplay", model: "showcase")
      let server = try RemoteServer(pairingLink: pairing, model: model, store: MemoryStore())
      var shell = server.shell().makeAsyncIterator()
      _ = try #require(try await shell.next())
      let providers = try await server.providers()
      try #require(providers.contains { $0.instanceId == model.instanceId })
      #expect(try await server.pairedAttention().isEmpty)

      let git = Process()
      git.executableURL = URL(filePath: "/usr/bin/git")
      git.arguments = ["init", "-q", "-b", "sample", folder.path]
      git.environment = ["HOME": folder.path, "GIT_CONFIG_NOSYSTEM": "1"]
      try git.run()
      git.waitUntilExit()
      try #require(git.terminationStatus == 0)

      let project = UUID().uuidString
      let thread = UUID().uuidString
      try await server.send(.newProject(id: project, title: "Replay project", path: folder.path))
      try await server.startChat(
        project: project, id: thread, model: model,
        mode: "approval-required", branch: "sample", path: nil)
      var latest = ShellState()
      while let state = try await shell.next() {
        if state.chats.contains(where: { $0.id == thread }) {
          latest = state
          break
        }
      }
      let workspace = Workspace(server, Preferences(), Tabs(), live: false)
      workspace.update(latest)
      workspace.open(thread)
      #expect(workspace.current?.id == thread)

      var chat = server.chat(thread).makeAsyncIterator()
      _ = try #require(try await chat.next())
      try await server.send(.message(thread, text: "Add a clamp function and run the tests."))
      var message: String?
      var approved = false
      var completed = false
      for _ in 0..<150 {
        guard case .upsert(let row) = try await chat.next() else { continue }
        if row.role == .user { message = row.id }
        if case .approval = row.detail, !approved, let request = row.requestID {
          try await server.send(.approve(thread, requestID: request, decision: .accept))
          approved = true
        }
        if row.role == .assistant && !row.streaming && row.text.contains("Done") {
          completed = true
          break
        }
      }
      try #require(approved && completed)
      while let state = try await shell.next() {
        if state.chats.first(where: { $0.id == thread })?.status == .done { break }
      }

      let file = "sample.txt"
      try Data("Replay source\n".utf8).write(to: folder.appending(path: file))
      try await server.stagePath(file, in: folder.path, branch: "sample", staged: true)
      #expect(try await server.stagedPaths(in: folder.path, branch: "sample") == [file])
      try await server.stagePath(file, in: folder.path, branch: "sample", staged: false)
      #expect(try await server.stagedPaths(in: folder.path, branch: "sample").isEmpty)
      #expect(FileManager.default.fileExists(atPath: folder.appending(path: file).path))
      try await server.stagePath(file, in: folder.path, branch: "sample", staged: true)
      try Data("Unstaged follow-up\n".utf8).write(to: folder.appending(path: file))
      try await server.commitIndex(
        folder.path, branch: "sample", paths: [file], message: "Add Replay sample")
      let patch = try await server.patch(folder.path, path: file)
      #expect(patch.contains("-Replay source"))
      #expect(patch.contains("+Unstaged follow-up"))
      #expect(try await server.stagedPaths(in: folder.path, branch: "sample").isEmpty)
      try Data("Replay source\n".utf8).write(to: folder.appending(path: file))

      try #require(message != nil)
      try await server.send(.archive(thread))
      #expect(try await server.archivedChats().contains { $0.id == thread })
      try await server.send(.unarchive(thread))
      #expect(try await !server.archivedChats().contains { $0.id == thread })

      let prefs = try await server.hostPreferences()
      try await server.hostFlag(.defaultAutoPull, on: prefs.defaultAutoPull != true)
      #expect(try await server.hostPreferences().defaultAutoPull == (prefs.defaultAutoPull != true))
      try await server.worktreeRetention("worktreeAfterDays", days: 30)
      #expect(try await server.hostPreferences().storageCleanup?.worktreeAfterDays == 30)
      try await server.saveSchedule(
        nil, title: "Replay interval", prompt: "Summarize the sample",
        minutes: 60, project: project, model: model)
      let schedules = try await server.schedules()
      let task = try #require(schedules.first { $0.title == "Replay interval" })
      try await server.enableSchedule(task.id, enabled: false)
      #expect(try await server.schedules().first { $0.id == task.id }?.enabled == false)
      try await server.deleteSchedule(task.id)
      #expect(try await server.schedules().isEmpty)

      let alternate = FoxModel(instanceId: model.instanceId, model: "todo-list")
      try await server.raceChat(
        thread, task: "Compare two approaches to a clamp function.",
        agents: [model, alternate], attachments: [])
      let groups = try await server.workGroups()
      let race = try #require(groups.swarms.first { $0.leadThreadId == thread })
      #expect(race.race != nil)
      #expect(race.workers.count == 2)
    }
  #endif

  private actor MemoryStore: SessionStore {
    var data: [String: Data] = [:]
    func save(_ value: Data?, base: URL, environmentID: String) {
      data[base.absoluteString + environmentID] = value
    }
    func load(base: URL, environmentID: String) -> Data? {
      data[base.absoluteString + environmentID]
    }
  }
  private struct EchoSession: TerminalSession {
    let session: any TerminalSession
    let index: Int
    func events() -> AsyncThrowingStream<TerminalEvent, Error> {
      AsyncThrowingStream { out in
        let task = Task {
          do {
            var bytes = Data()
            var signaled = false
            var started = false
            for try await event in session.events() {
              out.yield(event)
              switch event {
              case .snapshot(let data): bytes = data
              case .output(let data): bytes.append(data)
              default: continue
              }
              let screen = String(decoding: bytes, as: UTF8.self)
              if !started, screen.contains("work $ ") {
                started = true
                try await session.write(
                  Data(
                    "PS1='work $ '; printf '\\033[2J\\033[H'; echo Shell $((100 + \(index))) ready\r"
                      .utf8))
              }
              if !signaled {
                if screen.contains("Shell \(100+index) ready") {
                  signaled = true
                  out.yield(.title("Echo verified"))
                }
              }
            }
            out.finish()
          } catch { out.finish(throwing: error) }
        }
        out.onTermination = { _ in task.cancel() }
      }
    }
    func write(_ bytes: Data) async throws { try await session.write(bytes) }
    func resize(_ size: TerminalSize) async throws { try await session.resize(size) }
  }
  private final class CaptureWindow: NSWindow {
    override var occlusionState: NSWindow.OcclusionState { [.visible] }
  }
  @MainActor private func snap(_ view: NSView, _ name: String) throws {
    guard let path = ProcessInfo.processInfo.environment["FOX_MAC_PICTURES"] else { return }
    let folder = URL(filePath: path)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    view.layoutSubtreeIfNeeded()
    let image = try #require(
      NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width),
        pixelsHigh: Int(view.bounds.height), bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
        bitsPerPixel: 32))
    image.size = view.bounds.size
    view.cacheDisplay(in: view.bounds, to: image)
    if let w = view as? Workspace {
      for host in w.panes.values where !host.isHidden {
        guard let term = host.content as? TerminalView else { continue }
        if let pixels = term.offscreenBitmap() {
          var rect = term.convert(term.bounds, to: w)
          rect.origin.y = w.bounds.height - rect.maxY
          NSGraphicsContext.saveGraphicsState()
          NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
          NSImage(cgImage: pixels, size: rect.size).draw(in: rect)
          NSGraphicsContext.restoreGraphicsState()
        }
      }
    }
    try image.representation(using: .png, properties: [:])?.write(
      to: folder.appending(path: name + ".png"))
  }
  @MainActor private func exercise(_ link: URL, folder: URL) async throws {
    let store = MemoryStore()
    let model = FoxModel(instanceId: "devReplay", model: "showcase")
    let server = try RemoteServer(pairingLink: link, model: model, store: store)
    var states = server.connection().makeAsyncIterator()
    var shell = server.shell().makeAsyncIterator()
    let initial = try #require(try await shell.next())
    let project = try #require(initial.projects.first)
    var identity: ServerInfo?
    while let state = await states.next() {
      if case .ready(let info) = state {
        identity = info
        break
      }
    }
    let info = try #require(identity)
    let restored = try RemoteServer(
      base: Destination.origin(link), credential: .stored,
      model: FoxModel(instanceId: "codex", model: "default"),
      expectedEnvironmentID: info.environmentID, store: store)
    var mirror = restored.shell().makeAsyncIterator()
    #expect(try await mirror.next() == initial)
    let empty = UUID().uuidString
    try await restored.send(.newChat(projectID: project.id, id: empty, title: "Provider selection"))
    try await restored.send(.selectModel(empty, model))
    try await restored.send(.archive(empty))
    let extraID = UUID().uuidString
    try await server.send(.newProject(id: extraID, title: "Sample", path: folder.path))
    let git = Process()
    git.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    git.arguments = ["init", "-q", "-b", "sample", folder.path]
    git.environment = ["HOME": folder.path, "GIT_CONFIG_NOSYSTEM": "1"]
    try git.run()
    git.waitUntilExit()
    try Data("New text".utf8).write(to: folder.appending(path: "sample.txt"))
    let checkout = try await server.checkout(folder.path)
    #expect(checkout.workingTree.files.first?.path == "sample.txt")
    #expect(try await server.patch(folder.path, path: "sample.txt").contains("New text"))
    _ = try await server.git(
      folder.path, branch: "sample", message: "Add sample", paths: ["sample.txt"])
    #expect(try await server.checkout(folder.path).workingTree.files.isEmpty)
    let refs = try await server.branches(folder.path)
    #expect(refs.contains { $0.name == "sample" && $0.current })
    let makeBranch = Process()
    makeBranch.executableURL = git.executableURL
    makeBranch.arguments = ["-C", folder.path, "branch", "isolated"]
    makeBranch.environment = git.environment
    try makeBranch.run()
    makeBranch.waitUntilExit()
    try #require(makeBranch.terminationStatus == 0)
    let worktree = try await server.createWorktree(folder.path, "isolated")
    #expect(worktree != folder.path)
    let configured = UUID().uuidString
    try await server.startChat(
      project: extraID, id: configured, model: model, mode: "approval-required", branch: "isolated",
      path: worktree)
    while let state = try await shell.next() {
      if state.chats.contains(where: { $0.id == configured }) { break }
    }
    #expect(await server.directory(configured) == worktree)
    try await server.send(.archive(configured))
    let entries = try await server.folders(project.path)
    #expect(entries.contains { $0.fullPath == project.path })
    let providers = try await server.providers()
    try #require(providers.contains { $0.instanceId == "devReplay" })
    let titles = [
      "Clamp numeric ranges", "Keyboard navigation", "Search history", "Dark mode contrast",
      "Fix tab overflow", "Restore draft focus", "Offline maps", "Compass calibration",
      "Indexed routes", "Package manifest", "Project switcher", "VoiceOver labels",
      "Update fixtures", "Release checklist", "Cache cleanup", "Build times", "Snapshot tests",
      "Settings layout", "Terminal resize", "Scroll position",
    ]
    let ids = titles.map { _ in UUID().uuidString }
    for (id, title) in zip(ids, titles) {
      try await server.send(.newChat(projectID: project.id, id: id, title: title))
    }
    let id = ids[0]
    var latest = initial
    while let state = try await shell.next() {
      latest = state
      if Set(ids).isSubset(of: state.chats.map(\.id)) { break }
    }
    #expect(latest.projects.contains { $0.id == extraID })
    #expect(Set(ids).isSubset(of: latest.chats.map(\.id)))
    let window = CaptureWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1180, height: 785), styleMask: .borderless,
      backing: .buffered, defer: false)
    let app = Application(server: server, live: false, window: window)
    let w = app.workspace
    var prefs = Preferences()
    prefs.mode = .dark
    w.apply(prefs)
    w.providers = providers
    w.status.stringValue = "Studio  ·  Connected"
    for key in ids.prefix(3).reversed() { w.tabs.open(key) }
    w.update(latest)
    w.layoutSubtreeIfNeeded()
    let c = try #require(w.primary)
    var chat = server.chat(id).makeAsyncIterator()
    guard case .snapshot(let rows) = try await chat.next() else {
      throw FoxClientError.invalidFrame
    }
    c.transcript.accept(.snapshot(rows))
    c.editor.string = "Add a clamp function next to sum and run the tests."
    c.textDidChange(Notification(name: NSText.didChangeNotification))
    c.append([Attachment(name: "Notes.txt", text: "Use integers")])
    c.submit()
    var approved = false
    var complete = false
    for _ in 0..<150 {
      guard let change = try await chat.next() else { break }
      c.transcript.accept(change)
      c.transcript.flush()
      if case .upsert(let row) = change {

        if row.role == .user {
          let ref = try #require(row.attachments.first)
          let data = try await server.asset(["_tag": "attachment", "attachmentId": ref.id])
          #expect(data == Data("Use integers".utf8))
        }
        if case .approval(_, _, let options, nil) = row.detail, !approved {
          while let state = try await shell.next() {
            if state.chats.first(where: { $0.id == id })?.status == .needsYou {
              w.update(state)
              break
            }
          }
          let edit = try #require(c.transcript.items.last { $0.role == .diff })
          await c.transcript.waitForDetail(edit.id)
          let full = try #require(c.transcript.items.first { $0.id == edit.id })
          #expect(full.displayText.contains("clamp"))
          if ProcessInfo.processInfo.environment["FOX_MAC_PICTURES"] != nil {
            for look in Look.allCases {
              var style = prefs
              style.look = look
              let preview = Workspace(server, style, w.tabs, live: false)
              let scene = CaptureWindow(
                contentRect: w.bounds, styleMask: .borderless, backing: .buffered, defer: false)
              scene.contentView = preview
              preview.providers = providers
              preview.status.stringValue = "Studio  ·  Connected"
              preview.update(w.shell)
              preview.layoutSubtreeIfNeeded()
              let view = try #require(preview.primary)
              view.transcript.accept(.snapshot(c.transcript.items))
              for width in [1180, 700] {
                scene.setContentSize(NSSize(width: width, height: width == 700 ? 720 : 800))
                try snap(preview, "\(look.label)-\(width)")
              }
            }
          }
          let choice = try #require(options.first { $0.decision == .accept })
          try #require(row.requestID != nil)
          #expect(!c.transcript.approveVisible(12))
          let index = try #require(row.responses.firstIndex(of: choice.label))
          try #require(c.transcript.approveVisible(index))
          #expect(!c.transcript.approveVisible(index))
          approved = true
        }
        if row.role == .assistant && !row.streaming && row.text.contains("Done") {
          complete = true
          break
        }
      }
    }
    #expect(approved && complete)
    while let state = try await shell.next() {
      if state.chats.first(where: { $0.id == id })?.status == .done {
        w.update(state)
        break
      }
    }
    c.editor.string = "Add a test for the lower bound too."
    c.textDidChange(Notification(name: NSText.didChangeNotification))
    let changed = try #require(c.transcript.items.last { $0.role == .diff })
    await c.transcript.waitForDetail(changed.id)
    c.transcript.toggle(changed.id)
    await c.transcript.waitForDetail(changed.id)
    let change = try #require(c.transcript.items.first { $0.id == changed.id })
    #expect(change.activityMetadata.additions == "+4")
    #expect(change.displayText.contains("clamp"))
    c.transcript.toggle(changed.id)
    let tool = try #require(c.transcript.items.last { $0.outputOmitted == true })
    c.transcript.toggle(tool.id)
    await c.transcript.waitForDetail(tool.id)
    #expect(c.transcript.items.first { $0.id == tool.id }?.needsBody == false)
    window.setContentSize(NSSize(width: 1180, height: 980))
    try snap(w, "chat")
    c.transcript.scrollToStart()
    try snap(w, "history")
    w.showPalette()
    try snap(w, "search")
    w.hidePalette()
    window.setContentSize(NSSize(width: 700, height: 640))
    try snap(w, "compact")
    w.toggleSidebar()
    try snap(w, "overlay")
    w.toggleSidebar()
    window.setContentSize(NSSize(width: 1520, height: 870))
    let settings = Settings(w)
    settings.page = .appearance
    settings.render()
    let panel = NSWindow(
      contentRect: NSRect(origin: .zero, size: settings.idealSize), styleMask: .borderless,
      backing: .buffered, defer: false)
    panel.contentView = settings
    try snap(settings, "settings")
    settings.page = .keyboard
    settings.render()
    panel.setContentSize(settings.idealSize)
    try snap(settings, "shortcuts")
    w.p.origin = try Destination.origin(link).absoluteString
    #if FOX_STORE
      settings.page = .permissions
    #else
      settings.page = .browser
    #endif
    settings.render()
    panel.setContentSize(settings.idealSize)
    try snap(settings, "more")
    let intro = Welcome(w.s)
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent()
    intro.logo.image = NSImage(contentsOf: root.appending(path: "assets/fox/macos/AppIcon.icns"))
    panel.setContentSize(NSSize(width: 620, height: 510))
    panel.contentView = intro
    try snap(intro, "welcome")
    if let icon = intro.logo.image?.tiffRepresentation,
      let png = NSBitmapImageRep(data: icon)?.representation(using: .png, properties: [:])
    {
      let file = try await server.upload(name: "Fox.png", mime: "image/png", data: png)
      #expect(file.type == .image)
      let bytes = try await server.asset(["_tag": "attachment", "attachmentId": file.id])
      #expect(bytes == png)
      c.append([
        Attachment(name: "Fox.png", bytes: bytes),
        Attachment(name: "Notes.txt", text: "Use integers"),
      ])
      w.layoutSubtreeIfNeeded()
      c.transcript.scrollToStart()
      try snap(w, "attachments")
      c.clearFiles()
    }
    var sessions: [any TerminalSession] = []
    for i in 1...6 {
      if i == 2 { window.setContentSize(NSSize(width: 1440, height: 920)) }
      w.addTerminal(tab: i > 3, down: i == 2)
      w.layoutSubtreeIfNeeded()
      guard case .terminal(let thread, let terminal) = w.leaves.last else {
        throw FoxClientError.invalidFrame
      }
      let ref = TerminalRef(chatID: thread, terminalID: terminal)
      let term = try #require(w.panes[.terminal(thread, terminal)]?.content as? TerminalView)
      try await server.send(.openTerminal(ref, cwd: project.path, size: term.terminalSize))
      let session = server.terminal(ref, size: term.terminalSize)
      sessions.append(session)
      let signal = AsyncStream<Void>.makeStream()
      let title = term.onTitle
      term.onTitle = { value in
        if value == "Echo verified" { signal.continuation.finish() } else { title?(value) }
      }
      term.onError = { error in
        Issue.record("Terminal error \(error)")
        signal.continuation.finish()
      }
      term.onExit = { code in
        Issue.record("Terminal exited \(String(describing:code))")
        signal.continuation.finish()
      }
      #expect(term.theme.background == w.s.terminalTheme.background)
      term.connect(EchoSession(session: session, index: i))
      for await _ in signal.stream {}
      term.onError = nil
      term.onExit = nil
      let contents = term.accessibilityValue() as? String ?? ""
      #expect(contents.contains("Shell \(100+i) ready"), "Shell \(i) got \(contents.suffix(180))")

      if i == 1 {
        let rows = c.transcript.items
        for look in Look.allCases {
          prefs.look = look
          w.apply(prefs)
          w.layoutSubtreeIfNeeded()
          w.primary?.transcript.accept(.snapshot(rows))
          w.primary?.transcript.toggle(tool.id)
          #expect(term.theme.background == w.s.terminalTheme.background)
          try snap(w, "\(look.label)-1520")
        }
        prefs.look = .fox
        w.apply(prefs)
        w.layoutSubtreeIfNeeded()
        w.primary?.transcript.accept(.snapshot(rows))
      }
      if i == 3 {
        #expect(w.panes.count == 4)
        try snap(w, "four-panes")
        w.toggleZoom(w.leaves.last)
        try snap(w, "zoom")
        w.toggleZoom(w.leaves.last)
      }
    }
    #expect(sessions.count == 6)
    print(
      "Replay test process footprint MiB (20 created chats, six connected shells, offscreen)",
      Double(footprint()) / 1_048_576)

    try await server.send(.rename(id, title: "Clamp tests"))
    try await server.send(.archive(id))
    try await server.send(.unarchive(id))
    let questionID = ids[1]
    try await server.send(
      .selectModel(questionID, .init(instanceId: "devReplay", model: "question")))
    var qa = server.chat(questionID).makeAsyncIterator()
    guard case .snapshot = try await qa.next() else { throw FoxClientError.invalidFrame }
    try await server.send(.message(questionID, text: "Choose a preference."))
    var answered = false
    for _ in 0..<60 {
      guard let update = try await qa.next() else { break }
      if case .upsert(let item) = update, case .questions(let list) = item.detail,
        let question = list.first,
        let choice = question.choices.first, let request = item.requestID
      {
        try await server.send(
          .answer(questionID, requestID: request, answers: [question.id: choice.value]))
        answered = true
        break
      }
    }
    #expect(answered)
    let streamID = ids[2]
    try await server.send(
      .selectModel(streamID, .init(instanceId: "devReplay", model: "bench-stream")))
    var streaming = server.chat(streamID).makeAsyncIterator()
    guard case .snapshot = try await streaming.next() else { throw FoxClientError.invalidFrame }
    try await server.send(.message(streamID, text: "Start a long response."))
    while let update = try await streaming.next() {
      if case .upsert(let row) = update, row.role == .assistant { break }
    }
    try await server.send(.deliver(streamID, text: "Wait for completion.", mode: .queue))
    var inspection = restored.chat(streamID).makeAsyncIterator()
    guard case .snapshot(let queued) = try await inspection.next() else {
      throw FoxClientError.invalidFrame
    }
    #expect(queued.contains { $0.state == .queued })
    try await server.send(.stop(streamID))
    await server.notify(.sleep)
    while let state = await states.next() { if case .waiting = state { break } }
    await server.notify(.wake)
    var resumed = false
    while let state = await states.next() {
      if case .ready = state {
        resumed = true
        break
      }
    }
    #expect(resumed)
    try await server.send(.rename(id, title: "After wake"))
  }
#endif

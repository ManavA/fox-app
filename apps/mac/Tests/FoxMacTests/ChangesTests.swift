#if !FOX_STORE
  import AppKit
  @testable import FoxKit
  import Testing

  @testable import FoxMac

  @Suite(.serialized)
  struct NativeChangesTests {
    @Test func stageAndUnstageMixedChanges() throws {
      let fixture = try GitFixture()
      defer { fixture.remove() }
      let file = "notes.txt"
      let original = (1...30).map { "line \($0)" }.joined(separator: "\n") + "\n"
      try fixture.write(file, original)
      try fixture.git(["add", "--", file])
      try fixture.git(["commit", "-m", "Initial"])
      let edit = original.replacingOccurrences(of: "line 2\n", with: "first edit\n")
        .replacingOccurrences(of: "line 28\n", with: "last edit\n")
      try fixture.write(file, edit)
      let index = LocalGitIndex(root: fixture.root, branch: "main", homeOverride: fixture.home)

      let patch = try index.patch(file, staged: false)
      #expect(patch.hunks.count == 2)
      try index.stageHunk(0, path: file, displayed: patch, staged: true)
      #expect(try index.stagedPaths() == [file])
      let staged = try index.patch(file, staged: true)
      #expect(staged.hunks.count == 1)
      #expect(staged.hunks[0].contains("+first edit"))
      #expect(try index.patch(file, staged: false).hunks[0].contains("+last edit"))
      #expect(throws: LocalGitIndex.Problem.stalePatch) {
        try index.stageHunk(1, path: file, displayed: patch, staged: true)
      }
      try index.stageHunk(0, path: file, displayed: staged, staged: false)
      #expect(try index.stagedPaths().isEmpty)

      try index.stageFile(file, staged: true)
      #expect(try index.patch(file, staged: true).hunks.count == 2)
      try index.stageFile(file, staged: false)
      #expect(try index.stagedPaths().isEmpty)
      #expect(try String(contentsOf: fixture.root.appending(path: file), encoding: .utf8) == edit)
      let mismatch = LocalGitIndex(root: fixture.root, branch: "other", homeOverride: fixture.home)
      #expect(throws: LocalGitIndex.Problem.wrongCheckout) {
        try mismatch.stageFile(file, staged: true)
      }
      #expect(throws: LocalGitIndex.Problem.wrongCheckout) {
        try index.stageFile("../outside", staged: true)
      }
    }

    @MainActor @Test(arguments: [ChangesScope.staged, .unstaged])
    func aScopeShowsOnlyItsPartOfAFile(_ scope: ChangesScope) async throws {
      let fixture = try GitFixture()
      defer { fixture.remove() }
      for file in ["both.txt", "later.txt"] { try fixture.write(file, "first\n") }
      try fixture.git(["add", "--", "."])
      try fixture.git(["commit", "-m", "Initial"])
      let index = LocalGitIndex(root: fixture.root, branch: "main", homeOverride: fixture.home)
      try fixture.write("both.txt", "ready\n")
      try index.stageFile("both.txt", staged: true)
      try fixture.write("both.txt", "still open\n")
      try fixture.write("later.txt", "still open\n")
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 700),
        styleMask: .borderless, backing: .buffered, defer: false)
      let app = Application(server: WorkspacePictureServer(), live: false, window: window)
      let panel = Inspector("Changes", "distance", WorkspacePictureServer(), app.workspace)
      panel.showingChanges = true
      panel.changesScope = scope
      (panel.localIndex, panel.staged, panel.unstagedPaths) = (index, try index.stagedPaths(), try index.unstagedPaths())
      panel.render(try JSONDecoder().decode(Checkout.self, from: Data("""
        {"isRepo":true,"hasPrimaryRemote":false,"isDefaultRef":true,"refName":"main","workingTree":{"rootPath":"\(fixture.root.path)",
        "files":[{"path":"both.txt","insertions":1,"deletions":1},{"path":"later.txt","insertions":1,"deletions":1}]}}
        """.utf8)))
      #expect(panel.inlineDiff.files.map(\.path) == (scope == .staged ? ["both.txt"] : ["both.txt", "later.txt"]))
      panel.loadInlinePatch("both.txt")
      await panel.inlineTasks["both.txt"]?.value
      let patch = try #require(panel.inlineDiff.patches["both.txt"])
      #expect(patch.contains("+ready") == (scope == .staged) && patch.contains("+still open") == (scope == .unstaged))
    }

    @Test func commitOnlyTheIndex() throws {
      let fixture = try GitFixture()
      defer { fixture.remove() }
      try fixture.write("mixed.txt", "first\n")
      try fixture.git(["add", "--", "mixed.txt"])
      try fixture.git(["commit", "-m", "Initial"])
      let index = LocalGitIndex(root: fixture.root, branch: "main", homeOverride: fixture.home)
      try fixture.write("mixed.txt", "staged\n")
      try index.stageFile("mixed.txt", staged: true)
      try fixture.write("mixed.txt", "working\n")
      try index.commit("Update mixed.txt", paths: ["mixed.txt"])
      #expect(try index.stagedPaths().isEmpty)
      #expect(try index.patch("mixed.txt", staged: false).hunks[0].contains("-staged\n+working"))
    }

    @Test @MainActor func inspectorLayout() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let fixture = FixtureServer(sample: true)
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 900, height: 760), styleMask: .borderless,
        backing: .buffered, defer: false)
      let app = Application(server: fixture, live: false, window: window)
      app.workspace.providers = await fixture.providers()
      app.workspace.status.stringValue = "Sample project"
      var updates = fixture.shell().makeAsyncIterator()
      app.workspace.update(try #require(try await updates.next()))
      let workspace = app.workspace
      let chat = try #require(workspace.primary)
      var transcript = fixture.chat(chat.id).makeAsyncIterator()
      chat.transcript.accept(try #require(try await transcript.next()))
      chat.transcript.flush()
      #expect(workspace.inspector == nil)
      let panel = try #require(workspace.inspector("Changes"))
      let checkout = await fixture.checkout("/sample/trail-atlas")
      panel.changesScope = .turn
      workspace.chromeChangesCount = nil
      panel.render(checkout)
      #expect(workspace.chromeChangesCount == checkout.workingTree.files.count)
      panel.changesScope = .uncommitted
      panel.render(checkout)
      panel.diff("Sources/MapCamera.swift")
      await panel.previewTask?.value
      #expect(Inspector.suggestCommit(["Sources/MapCamera.swift"]) == "Update MapCamera.swift")
      let pictureFolder = ProcessInfo.processInfo.environment["FOX_CHANGES_PICTURES"]
      for width: CGFloat in [900, 2560] {
        window.setContentSize(NSSize(width: width, height: 760))
        workspace.layoutSubtreeIfNeeded()
        #expect(panel.frame.width >= 330)
        let dock = try #require(panel.dockPane)
        #expect(workspace.tabs.layout?.leaves.contains(dock) == true)
        #expect(workspace.selected == dock)
        let host = try #require(workspace.panes[dock])
        #expect(host.frame.maxX == workspace.canvas.bounds.maxX - PaneView.gap)
        if let pictureFolder {
          let folder = URL(filePath: pictureFolder)
          try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
          let image = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
          workspace.cacheDisplay(in: workspace.bounds, to: image)
          try #require(image.representation(using: .png, properties: [:])).write(
            to: folder.appending(path: "changes-\(Int(width)).png"))
        }
      }
      let old = panel.frame.width
      let handle = try #require(workspace.handles.values.first)
      handle.resize?(handle.ratio - 20 / handle.axisLength)
      workspace.layoutSubtreeIfNeeded()
      #expect(abs(panel.frame.width - old - 20) <= 1)
    }
  }

  @MainActor @Test func stagedAndUnstagedShowTheirOwnFilesAndLines() async throws {
    let fixture = try GitFixture()
    defer { fixture.remove() }
    for name in ["river.txt", "scale.txt"] { try fixture.write(name, "old\n") }
    try fixture.git(["add", "."])
    try fixture.git(["commit", "-qm", "Start"])
    try fixture.write("river.txt", "ready\n")
    try fixture.git(["add", "river.txt"])
    try fixture.write("scale.txt", "later\n")
    let index = LocalGitIndex(root: fixture.root, branch: "main", homeOverride: fixture.home)
    let checkout = try JSONDecoder().decode(Checkout.self, from: Data("""
      {"isRepo":true,"hasPrimaryRemote":false,"isDefaultRef":true,"refName":"main","hasUpstream":false,"hasWorkingTreeChanges":true,
       "aheadCount":0,"behindCount":0,"workingTree":{"files":[{"path":"river.txt","insertions":1,"deletions":1},
       {"path":"scale.txt","insertions":1,"deletions":1}]}}
      """.utf8))
    let stage = PanelStage()
    stage.w.inspectChanges()
    let panel = try #require(stage.inspector(.changes))
    try await panelWait("No checkout") { panel.checkoutStatus != nil && !panel.busy }
    for (scope, file, line) in [(ChangesScope.staged, "river.txt", "+ready"), (.unstaged, "scale.txt", "+later")] {
      panel.setScope(scope)
      try await panelWait("Still loading") { !panel.busy && panel.status.stringValue == "This scope requires access to the local Git index." }
      panel.localIndex = index
      panel.staged = try index.stagedPaths()
      panel.unstagedPaths = try index.unstagedPaths()
      panel.render(checkout)
      #expect(panel.inlineDiff.files.map(\.path) == [file])
      try await panelWait("No lines of \(file)") { panel.inlineDiff.patches[file]?.contains(line) == true }
    }
  }

  private struct GitFixture {
    let home: URL
    let root: URL

    init() throws {
      home = FileManager.default.temporaryDirectory.appending(
        path: "fox-index-" + UUID().uuidString)
      root = home.appending(path: "repo")
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      try git(["init", "-q", "-b", "main"])
      try git(["config", "user.name", "Fixture"])
      try git(["config", "user.email", "fixture@example.invalid"])
      try git(["config", "commit.gpgsign", "false"])
    }

    func write(_ name: String, _ text: String) throws {
      try Data(text.utf8).write(to: root.appending(path: name))
    }

    func remove() { try? FileManager.default.removeItem(at: home) }

    func git(_ arguments: [String]) throws {
      let process = Process()
      process.currentDirectoryURL = root
      process.executableURL = URL(filePath: "/usr/bin/git")
      process.arguments = arguments
      process.standardOutput = FileHandle.nullDevice
      process.standardError = FileHandle.nullDevice
      process.environment = [
        "HOME": home.path, "XDG_CONFIG_HOME": home.path,
        "PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0",
      ]
      try process.run()
      process.waitUntilExit()
      guard process.terminationStatus == 0 else { throw LocalGitIndex.Problem.gitFailed }
    }
  }
#endif

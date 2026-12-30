#if !FOX_STORE
  import AppKit
  import FoxKit
  import Testing

  @testable import FoxMac

  @MainActor
  struct NativeWorkLibraryTests {
    @Test func groupsAndImportsOffscreen() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let fixture = FixtureServer(sample: true)
      let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
      var shell = fixture.shell().makeAsyncIterator()
      workspace.update(try #require(try await shell.next()))
      let remote = try RemoteServer(
        base: try #require(URL(string: "http://127.0.0.1:15381")),
        credential: .stored, model: .init(instanceId: "devReplay", model: "multi-turn"))
      let sample = """
        {"running":1,"limit":4,"computers":[{"environmentId":"remote","label":"Studio Mac"}],
         "swarms":[{"swarmId":"group","title":"Compare two camera fixes","leadThreadId":"chat-0",
         "environmentId":"local","workers":[
         {"workerId":"a","title":"Camera transform","model":"Replay","environmentId":"local",
          "state":"done","threadId":"chat-2","changedFiles":{"count":2}},
         {"workerId":"b","title":"Camera bounds","environmentId":"remote","state":"running"}],
         "race":{"canUndo":false,"availableWorkerIds":["a"]}}]}
        """
      let groups = try JSONDecoder().decode(WorkGroups.self, from: Data(sample.utf8))
      #expect(groups.swarms.first?.race?.availableWorkerIds == ["a"])
      let library = WorkLibrary(workspace, .groups)
      library.rows.clear()
      library.showGroups(groups, remote: remote)
      func contains(_ root: NSView, title: String, label: String) -> Bool {
        if let button = root as? NSButton, button.title == title,
          button.accessibilityLabel() == label
        {
          return true
        }
        return root.subviews.contains { contains($0, title: title, label: label) }
      }
      #expect(contains(library, title: "Keep", label: "Keep Camera transform"))
      #expect(!contains(library, title: "Open", label: "Open Camera bounds"))
      let pictureFolder = ProcessInfo.processInfo.environment["FOX_LIBRARY_PICTURES"]
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 620, height: 560),
        styleMask: .borderless, backing: .buffered, defer: false)
      func capture(_ view: WorkLibrary, _ name: String) throws {
        guard let pictureFolder else { return }
        let folder = URL(filePath: pictureFolder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        try #require(image.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: name + ".png"))
      }
      try capture(library, "groups-and-races")
      let importer = WorkLibrary(workspace, .importing)
      let candidates = try JSONDecoder().decode(
        [AgentImportCandidate].self,
        from: Data(
          #"[{"path":"/sample/trail-atlas","title":"Trail Atlas","sources":["codex","claudeAgent"],"threadCount":7,"alreadyImported":false}]"#
            .utf8))
      importer.showCandidates(candidates, server: remote)
      #expect(contains(importer, title: "Import", label: "Import Trail Atlas"))
      try capture(importer, "import-chats")
    }
  }
#endif

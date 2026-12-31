#if !FOX_STORE
  import AppKit
  import FoxKit
  import Testing

  @testable import FoxMac

  @MainActor
  struct NativeWorkLibraryTests {
    @Test func importsOffscreen() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let fixture = FixtureServer(sample: true)
      let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
      var shell = fixture.shell().makeAsyncIterator()
      workspace.update(try #require(try await shell.next()))
      let remote = try RemoteServer(
        base: try #require(URL(string: "http://127.0.0.1:15381")),
        credential: .stored, model: .init(instanceId: "devReplay", model: "multi-turn"))
      func contains(_ root: NSView, title: String, label: String) -> Bool {
        if let button = root as? NSButton, button.title == title,
          button.accessibilityLabel() == label
        {
          return true
        }
        return root.subviews.contains { contains($0, title: title, label: label) }
      }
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

import AppKit
import Darwin
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct SettingsParityPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_PICTURES"] != nil))
  func captureSettingsAndPalette() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let path = try #require(ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_PICTURES"])
    let fixture = FixtureServer(sample: true)
    let application = Application(server: fixture, live: false)
    let workspace = application.workspace
    var shell = fixture.shell().makeAsyncIterator()
    workspace.update(try #require(try await shell.next()))
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","displayName":"Codex","driver":"codex","status":"ready","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},{"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","status":"ready","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]"#.utf8))
    workspace.permissions = ["settings:write", "providers:manage"]
    if let path = ProcessInfo.processInfo.environment["FOX_SETTINGS_KEYBINDINGS_FIXTURE"] {
      workspace.sharedKeybindings = try JSONDecoder().decode(
        SettingsKeybindings.self, from: Data(contentsOf: URL(filePath: path)))
    }
    let settings = Settings(workspace)
    let server = try RemoteServer(
      base: try #require(URL(string: "https://example.test")),
      credential: .stored, model: FoxModel(instanceId: "codex", model: "gpt-5.4"))
    func decode<T: Decodable>(_ json: String) throws -> T {
      try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }
    func populateVoice(_ rows: SettingsRows) throws {
      rows.clear()
      rows.section("Transcription")
      let catalog: VoiceModelCatalog = try decode(
        #"{"models":[{"id":"parakeet-unified-english","name":"Parakeet Unified English 0.6B","description":"English dictation","state":"downloadable","size":697000000,"active":true,"supportsTranslation":false}]}"#)
      settings.voiceContent(rows, server, catalog: catalog, cleanup: nil)
    }
    #if !FOX_STORE
      let preferences: HostPreferences = try decode(
        """
        {"continueThreadsAfterServerUpdate":true,"keepAwakeWhileAgentsWork":true,"terminalHost":false,
         "enableProviderUpdateChecks":true,"autoUpdateProviders":false,"promptSuggestionsEnabled":true,
         "defaultAutoPull":false,"removeAgentCreditsOnMerge":true,"pullRequestMergeMethod":"squash",
         "sidebarAutoSettleAfterDays":7,"sidebarAutoSettleOnMerge":true,"sidebarAutoSettleKeepPullRequests":false,
         "responseStreamingMode":"paragraph","newWorktreesStartFromOrigin":false,"worktreesDirectory":"",
         "storageCleanup":{"worktreeOnMerge":false,"worktreeOnDelete":true,"worktreeUnchanged":false,
          "worktreeAfterDays":30,"worktreeSettledAfterDays":null}}
        """)
      func populate(_ page: Settings.Page) throws -> Bool {
        guard let rows = settings.subviews.compactMap({ $0 as? SettingsRows }).first else {
          return false
        }
        let connected = workspace.connected
        workspace.connected = true
        defer { workspace.connected = connected }
        switch page {
        case .agents:
          let statuses: [SetupAgent] = try decode(
            """
            [{"instanceId":"codex","displayName":"Codex","driver":"codex",
             "version":"0.180.0","enabled":true,"installed":true,"auth":{"status":"authenticated"}},
             {"instanceId":"claude","displayName":"Claude","driver":"claudeAgent",
             "version":"2.1.358","enabled":true,"installed":true,"auth":{"status":"unauthenticated"},
             "setup":{"canAuthenticate":true},"versionAdvisory":{"latestVersion":"2.1.359","canUpdate":true}}]
            """)
          settings.agentCards(rows, setupRows: statuses.map(SetupRow.init), statuses: statuses,
            server: server, instanceSettings: try decode(
              #"{"providerInstances":{"codex":{"config":{"binaryPath":"codex","homePath":"~/.codex"}}}}"#))
        case .threads:
          rows.clear()
          settings.showNewProjectDefaults(rows, server: server, preferences: preferences)
          settings.showLocalAgentDefaults(rows)
          settings.showAutoSettle(rows, server, prefs: preferences)
          rows.section("Prompts")
          settings.showPromptSuggestions(rows, server, prefs: preferences)
          settings.showResponseStreaming(rows, server, prefs: preferences)
        case .tools:
          rows.clear()
          settings.toolsPage(
            rows, server,
            configured: try decode(#"{"mcpServers":[],"skills":[]}"#), discovered: [])
        case .learning:
          rows.clear()
          settings.learningPage(
            rows, server,
            learning: try decode(#"{"mode":"off","entries":[],"lessons":[]}"#), skills: [])
        case .voice:
          try populateVoice(rows)
        default: return false
        }
        return true
      }
    #else
      func populate(_ page: Settings.Page) throws -> Bool {
        guard page == .voice, let rows = settings.subviews.compactMap({ $0 as? SettingsRows }).first else { return false }
        try populateVoice(rows)
        return true
      }
    #endif
    let size = NSSize(width: 1440, height: 900)
    let window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    window.title = "Settings"
    window.isReleasedWhenClosed = false
    defer {
      window.close()
      application.main.close()
    }

    let root = URL(fileURLWithPath: path, isDirectory: true)
    let real = ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_REAL"] == "1"
    func capture(_ view: NSView, _ name: String, _ folder: URL) throws {
      window.contentView = view
      window.appearance = workspace.appearance
      window.setContentSize(size)
      view.frame = NSRect(origin: .zero, size: size)
      view.needsLayout = true
      view.layoutSubtreeIfNeeded()
      #expect(
        window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])
          == (workspace.s.dark ? .darkAqua : .aqua))
      if real {
        window.orderBack(nil)
        window.displayIfNeeded()
      }
      let picture: NSBitmapImageRep
      if real, let image = windowImage(window),
        image.width == Int(size.width * 2), image.height == Int(size.height * 2)
      {
        picture = NSBitmapImageRep(cgImage: image)
      } else {
        picture = try #require(
          NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
        picture.size = size
        view.cacheDisplay(in: NSRect(origin: .zero, size: size), to: picture)
        if real { print("Window capture unavailable for \(name); using AppKit bitmap.") }
      }
      #expect(!window.isKeyWindow)
      try #require(picture.representation(using: .png, properties: [:]))
        .write(to: folder.appending(path: name + ".png"))
      if real { window.orderOut(nil) }
    }

    let scene = Surface(frame: NSRect(origin: .zero, size: size))
    let shadow = Surface()
    let chrome = Surface()
    let origin = NSPoint(x: (size.width - settings.idealSize.width) / 2, y: 96)
    let inset = settings.idealSize
    let common: [(Settings.Page, Int)] = [
      (.general, 3), (.appearance, 7), (.chat, 4), (.keyboard, 19), (.voice, 2), (.agents, 3),
    ]
    #if FOX_STORE
      let positions = Dictionary(uniqueKeysWithValues: common)
      let pages = Settings.pages.map { ($0, positions[$0] ?? 1) }
    #else
      let pages = common + [(.threads, 4), (.tools, 1), (.learning, 1), (.permissions, 1)]
    #endif
    for (mode, folderName): (Mode, String) in [(.light, "light"), (.dark, "dark")] {
      let folder = root.appending(path: folderName, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      settings.change {
        $0.mode = mode
        $0.look = .classic
      }
      workspace.connected = false
      scene.put(workspace, 0, 0, size.width, size.height)
      scene.put(shadow, origin.x, origin.y, inset.width, inset.height)
      shadow.paint(workspace.s.canvas, 12)
      shadow.layer?.shadowColor = NSColor.black.cgColor
      shadow.layer?.shadowOpacity = mode == .dark ? 0.55 : 0.28
      shadow.layer?.shadowRadius = 18
      shadow.layer?.shadowOffset = CGSize(width: 0, height: -10)
      shadow.put(chrome, 0, 0, inset.width, inset.height)
      chrome.paint(workspace.s.canvas, 12, workspace.s.line)
      chrome.layer?.masksToBounds = true
      chrome.put(settings, 1, 1, inset.width - 2, inset.height - 2)
      for (page, positions) in pages {
        settings.select(page)
        let name = "settings-" + page.route
        _ = try populate(page)
        settings.layoutSubtreeIfNeeded()
        let scroll = page == .keyboard
          ? settings.subviews.compactMap { $0 as? OverlayScroll }.first
          : settings.subviews.compactMap { $0 as? SettingsRows }.first
        let available = max(0, (scroll?.documentView?.frame.height ?? 0) - (scroll?.contentSize.height ?? 0))
        for position in 0..<positions {
          if let scroll {
            let offset = available * CGFloat(position) / CGFloat(max(1, positions - 1))
            scroll.contentView.scroll(to: NSPoint(x: 0, y: offset))
            scroll.reflectScrolledClipView(scroll.contentView)
          }
          try capture(scene, position == 0 ? name : "\(name)-\(position + 1)", folder)
        }
      }
      settings.select(.general)
      let settingQuery = "theme"
      settings.search.stringValue = settingQuery
      settings.renderSelection()
      try capture(scene, "settings-search", folder)
      workspace.connected = true
      window.title = "Fox"
      shadow.isHidden = true
      workspace.showCommandPalette()
      let palette = try #require(workspace.palette)
      try capture(scene, "command-palette", folder)
      if let row = palette.choices.firstIndex(where: { $0.title == "New chat in..." }) {
        palette.select(row)
        palette.performSelection()
        try capture(scene, "command-palette-nested-projects", folder)
        palette.escape()
      }
      palette.field.stringValue = settingQuery
      palette.search?(settingQuery)
      try capture(scene, "command-palette-results-settings", folder)
      palette.field.stringValue = "no match in this fixture"
      palette.search?(palette.field.stringValue)
      try capture(scene, "command-palette-empty", folder)
      workspace.hidePalette()
      shadow.isHidden = false
    }
  }

  private func windowImage(_ window: NSWindow) -> CGImage? {
    typealias CopyImage = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage")
    else { return nil }
    return unsafeBitCast(symbol, to: CopyImage.self)(
      .null, CGWindowListOption.optionIncludingWindow.rawValue, CGWindowID(window.windowNumber),
      CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue()
  }
}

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
    workspace.providers = await fixture.providers()
    workspace.permissions = ["settings:write", "providers:manage"]
    let settings = Settings(workspace)
    #if !FOX_STORE
      let server = try RemoteServer(
        base: try #require(URL(string: "https://example.test")),
        credential: .stored, model: FoxModel(instanceId: "devReplay", model: "multi-turn"))
      func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
      }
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
            [{"instanceId":"demo-claude","displayName":"Claude","driver":"claudeAgent",
             "version":"2.1.358","enabled":true,"installed":true,"auth":{"status":"unauthenticated"},
             "setup":{"canAuthenticate":true},"versionAdvisory":{"latestVersion":"2.1.359","canUpdate":true}},
             {"instanceId":"demo-codex","displayName":"Codex","driver":"codex",
             "version":"0.180.0","enabled":true,"installed":true,"auth":{"status":"authenticated"}}]
            """)
          settings.agentCards(rows, setupRows: statuses.map(SetupRow.init), statuses: statuses)
        case .threads:
          rows.clear()
          settings.showLocalAgentDefaults(rows)
          settings.showAutoSettle(rows, server, prefs: preferences)
          rows.section("Prompts")
          settings.showPromptSuggestions(rows, server, prefs: preferences)
          settings.showResponseStreaming(rows, server, prefs: preferences)
        case .worktrees:
          settings.worktreePreferences(rows, server, prefs: preferences)
        case .sourceControl:
          rows.clear()
          settings.githubCard(rows, github: nil, available: false)
          settings.sourcePreferences(rows, server, prefs: preferences)
        case .maintenance:
          settings.maintenance(
            rows, server,
            database: try decode(#"{"databaseBytes":22000000,"reclaimableBytes":1700000}"#),
            report: nil)
          settings.restartPreferences(rows, server, prefs: preferences)
        case .archived:
          settings.showArchived(
            rows, chats: try decode(#"[{"id":"closed","title":"Sample archived chat"}]"#),
            server: server)
        case .access:
          rows.clear()
          settings.sharing(
            rows, server,
            clients: try decode(
              #"[{"sessionId":"session","client":{"label":"This device","deviceType":"desktop"},"current":true,"connected":true}]"#
            ),
            chats: [])
        case .computers:
          rows.clear()
          settings.environments(
            rows, server,
            computers: try decode(#"{"step":{"step":"idle"},"computers":[]}"#), memory: nil)
        case .scheduling:
          settings.scheduling(rows, server, schedules: [])
        case .diagnostics:
          settings.diagnostics(
            rows,
            data: try decode(
              #"{"retainedSampleCount":8,"topProcesses":[{"name":"Sample provider","avgCpuPercent":1.7,"currentRssBytes":75100000}]}"#
            ))
        case .tools:
          settings.toolsPage(
            rows, server,
            configured: try decode(#"{"mcpServers":[],"skills":[]}"#), discovered: [])
        default: return false
        }
        return true
      }
    #else
      func populate(_ page: Settings.Page) throws -> Bool { false }
    #endif
    let window = NSWindow(
      contentRect: NSRect(origin: .zero, size: settings.idealSize),
      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    window.title = "Settings"
    window.isReleasedWhenClosed = false
    defer {
      window.close()
      application.main.close()
    }

    let root = URL(fileURLWithPath: path, isDirectory: true)
    let real = ProcessInfo.processInfo.environment["FOX_SETTINGS_PARITY_REAL"] == "1"
    func capture(_ view: NSView, _ name: String, _ folder: URL, size: NSSize) throws {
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
      if real, let image = windowImage(window) {
        picture = NSBitmapImageRep(cgImage: image)
      } else {
        picture = try #require(
          NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height),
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

    for (mode, folderName): (Mode, String) in [(.light, "light"), (.dark, "dark")] {
      let folder = root.appending(path: folderName, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      settings.change {
        $0.mode = mode
        $0.look = .fox
      }
      workspace.connected = false
      window.title = "Settings"
      for page in Settings.pages {
        settings.select(page)
        let name = "settings-" + page.route
        try capture(settings, name, folder, size: settings.idealSize)
        if try populate(page) {
          try capture(settings, name + "-fixture", folder, size: settings.idealSize)
        }
      }
      settings.select(.general)
      #if FOX_STORE
        let settingQuery = "cleanup model"
      #else
        let settingQuery = "terminal colors"
      #endif
      settings.search.stringValue = settingQuery
      settings.renderSelection()
      try capture(settings, "settings-search", folder, size: settings.idealSize)
      workspace.connected = true
      window.title = "Fox"
      workspace.showCommandPalette()
      let palette = try #require(workspace.palette)
      try capture(workspace, "command-palette", folder, size: NSSize(width: 1152, height: 720))
      if let row = palette.choices.firstIndex(where: { $0.title == "New chat in..." }) {
        palette.select(row)
        palette.performSelection()
        try capture(
          workspace, "command-palette-projects", folder, size: NSSize(width: 1152, height: 720))
        palette.escape()
      }
      palette.field.stringValue = settingQuery
      palette.search?(settingQuery)
      try capture(
        workspace, "command-palette-settings", folder, size: NSSize(width: 1152, height: 720))
      palette.field.stringValue = "no match in this fixture"
      palette.search?(palette.field.stringValue)
      try capture(
        workspace, "command-palette-empty", folder, size: NSSize(width: 1152, height: 720))
      workspace.hidePalette()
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

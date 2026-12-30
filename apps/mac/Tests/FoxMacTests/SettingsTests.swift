import AppKit
import FoxKit
import Testing

@testable import FoxMac

@Suite(.serialized)
@MainActor
struct NativeSettingsTests {
  @Test func settingsNavigation() {
    let settings = makeSettings()
    #if FOX_STORE
      #expect(settings.idealSize.width == 570)
      #expect(settings.selection.subviews.count == 7)
    #else
      #expect(settings.subviews.contains { $0 is NSSearchField })
      #expect(
        settings.visiblePages.map(\.rawValue) == [
          "General", "Agents", "Appearance", "Keyboard shortcuts", "Threads", "Maintenance",
          "Learning", "Sharing & access", "Environments", "Tools", "About",
        ])
      settings.search.stringValue = "FoxDB sync"
      settings.openSearchResult()
      #expect(settings.page == .environments)
      settings.search.stringValue = "missing setting"
      settings.openSearchResult()
      #expect(settings.visiblePages.isEmpty)
      #expect(settings.page == .environments)
    #endif
  }

  #if !FOX_STORE
    @Test func themePreviewUsesSavedTerminalColors() throws {
      let settings = makeSettings()
      settings.select(.appearance)
      #expect(settings.subviews.contains { $0 is SettingsPreview })
      settings.change {
        $0.mode = .light
        $0.terminalColors = .dark
      }
      let style = settings.workspace.s
      let data = try JSONEncoder().encode(settings.workspace.p)
      let preferences = try JSONDecoder().decode(Preferences.self, from: data)
      #expect(preferences.terminalColors == .dark)
      #expect(TerminalColors.dark.theme(style).background == 0x15181d)
      #expect(TerminalColors.matchTheme.theme(style).background == style.canvas.terminalRGB)
      #expect(TerminalColors.light.theme(style).foreground == 0x22262b)
    }

    @Test func hostPagesHaveOfflineStates() {
      let settings = makeSettings()
      settings.workspace.connected = false
      for page: Settings.Page in [.maintenance, .learning, .sharing, .environments, .tools] {
        settings.select(page)
        #expect(settings.subviews.contains { $0 is SettingsRows })
        #expect(!containsWebView(settings))
      }
    }

    @Test func agentDefaultsRoundTrip() async throws {
      let settings = makeSettings()
      let workspace = settings.workspace
      workspace.providers = await FixtureServer(sample: true).providers()
      let provider = try #require(workspace.providers.first { !$0.models.isEmpty })
      let model = try #require(provider.models.first)
      let option = ModelSetting("effort", .choice("high"))
      settings.change {
        $0.agent = provider.instanceId
        $0.model = model.slug
        $0.agentOptions = [provider.instanceId: [model.slug: [option]]]
        $0.threadPermissions = "auto-accept-edits"
      }
      #expect(workspace.defaultModel?.options == [option])
      let prefs = try JSONDecoder().decode(
        Preferences.self, from: JSONEncoder().encode(workspace.p))
      #expect(prefs.threadPermissions == "auto-accept-edits")
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETTINGS_PICTURES"] != nil))
    func offscreenSettingsPictures() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let app = Application(server: FixtureServer(), live: false)
      let settings = Settings(app.workspace)
      let workspace = settings.workspace
      workspace.providers = await FixtureServer(sample: true).providers()
      workspace.connected = false
      workspace.permissions = ["Chat read", "Chat write"]
      let folder = URL(
        filePath: try #require(ProcessInfo.processInfo.environment["FOX_SETTINGS_PICTURES"]))
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let window = NSWindow(
        contentRect: NSRect(origin: .zero, size: settings.idealSize),
        styleMask: .borderless, backing: .buffered, defer: false)
      window.contentView = settings
      func capture(_ name: String) throws {
        settings.layoutSubtreeIfNeeded()
        let bitmap = try #require(settings.bitmapImageRepForCachingDisplay(in: settings.bounds))
        settings.cacheDisplay(in: settings.bounds, to: bitmap)
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: folder.appending(path: name + ".png"))
      }
      let remote = try RemoteServer(
        base: try #require(URL(string: "http://127.0.0.1:15381")),
        credential: .stored, model: FoxModel(instanceId: "devReplay", model: "multi-turn"))
      func decode<T: Decodable>(_ json: String, as _: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
      }
      settings.change { $0.mode = .light }
      for (index, page) in Settings.pages.enumerated() {
        settings.select(page)
        if let rows = settings.subviews.compactMap({ $0 as? SettingsRows }).first {
          switch page {
          case .maintenance:
            settings.maintenance(
              rows, remote,
              database: try decode(#"{"databaseBytes":22000000,"reclaimableBytes":1700000}"#),
              report: try decode(
                #"{"counts":{"removed":4,"kept":2,"failed":0},"bytesFreed":8250000,"finishedAt":"2025-01-01T10:00:00Z"}"#
              ))
          case .learning:
            settings.learningPage(
              rows, remote,
              learning: try decode(
                #"{"mode":"ask","entries":[{"id":"1","name":"run-focussed-tests","projectId":"alpha","status":"kept","summary":"Run the affected tests after code changes.","removed":"Run the full suite.","added":"Run tests for the files you changed."}]}"#
              ),
              skills: try decode(
                #"[{"name":"review-patches","description":"Review changes before opening a pull request.","instructions":"Check the diff and run the tests.","projectId":"alpha"}]"#
              ))
          case .sharing:
            settings.sharing(
              rows, remote,
              clients: try decode(
                #"[{"sessionId":"1","client":{"label":"This Mac","deviceType":"desktop"},"current":true,"connected":true},{"sessionId":"2","client":{"label":"Phone","deviceType":"mobile"},"current":false,"connected":true}]"#
              ),
              chats: try decode(
                #"[{"threadId":"1","shareId":"1","title":"Review the build","guestName":null}]"#))
          case .environments:
            settings.environments(
              rows, remote,
              computers: try decode(
                #"{"step":{"step":"idle"},"computers":[{"environmentId":"one","label":"Studio Mac","access":"memory","status":"on"}]}"#
              ),
              memory: try decode(
                #"{"projects":[{"projectId":"alpha","title":"Example project","on":true,"heldBack":2}],"allProjects":false,"computers":[{"environmentId":"one","syncing":false,"offers":[]}]}"#
              ))
          case .tools:
            settings.toolsPage(
              rows, remote,
              configured: try decode(
                #"{"mcpServers":[{"name":"documentation","definedBy":"settings","enabled":true}],"skills":[{"name":"review-patches","description":"Review changes before opening a pull request.","enabled":true}]}"#
              ),
              discovered: try decode(#"[{"name":"work-tracker","sources":[{"agent":"Preview"}]}]"#))
          default: break
          }
        }
        try capture(
          String(format: "%02d", index + 1) + "-"
            + page.rawValue
            .lowercased().replacingOccurrences(of: " & ", with: "-").replacingOccurrences(
              of: " ", with: "-"))
      }
      settings.select(.appearance)
      settings.change {
        $0.mode = .dark
        $0.terminalColors = .light
      }
      try capture("12-appearance-dark")
      settings.change {
        $0.look = .oled
        $0.terminalColors = .phosphor
      }
      try capture("13-appearance-oled")
    }

    private func containsWebView(_ view: NSView) -> Bool {
      view is Browser || view.subviews.contains(where: containsWebView)
    }
  #endif

  private func makeSettings() -> Settings {
    NSApplication.shared.setActivationPolicy(.prohibited)
    return Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
  }
}

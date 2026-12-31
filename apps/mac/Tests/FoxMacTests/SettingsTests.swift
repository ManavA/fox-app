import AppKit
import FoxKit
import FoxTerm
import class SwiftUI.NSHostingView
import Testing

@testable import FoxMac

@Suite(.serialized)
@MainActor
struct NativeSettingsTests {
  @Test func settingsSidebarShowsEveryRowOrFades() {
    let frame = SettingsWindow(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    defer { frame.close() }
    let settings = frame.settings
    for page in [Settings.Page.general, .chat, .about] {
      settings.select(page)
      frame.setContentSize(SettingsWindow.initialSize)
      settings.layoutSubtreeIfNeeded()
      #expect(settings.navigationFade.isHidden, "\(page)")
      frame.setContentSize(SettingsWindow.minimumSize)
      settings.layoutSubtreeIfNeeded()
      settings.navigation.contentView.scroll(to: .zero)
      #expect(!settings.navigationFade.isHidden, "\(page)")
      #expect(frame.title == page.rawValue)
    }
  }

  @Test func narrowSettingsKeepTheirControlsApart() throws {
    let frame = SettingsWindow(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    defer { frame.close() }
    let settings = frame.settings
    frame.setContentSize(SettingsWindow.minimumSize)
    settings.select(.agents)
    settings.layoutSubtreeIfNeeded()
    let bar = try #require(settings.scopeBar)
    bar.layoutSubtreeIfNeeded()
    let choices = bar.subviews.filter { $0 is Choice }
    #expect(choices.count == 2)
    for choice in choices { #expect(settings.convert(choice.bounds, from: choice).maxX <= settings.bounds.width) }
    settings.select(.sourceControl)
    settings.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.contentView.bounds.minY == 0)
    #expect(settings.navigation.frame.minY >= settings.search.frame.maxY)
    settings.select(.appearance)
    settings.layoutSubtreeIfNeeded()
    let toolbar = try #require(settings.themeSearch.superview)
    toolbar.layoutSubtreeIfNeeded()
    for (index, first) in toolbar.subviews.enumerated() {
      for second in toolbar.subviews.dropFirst(index + 1) {
        #expect(!first.frame.intersects(second.frame))
      }
    }
  }

  @Test func settingsNavigation() {
    let settings = makeSettings()
    #if FOX_STORE
      #expect(settings.subviews.contains { $0 is NSSearchField })
      #expect(settings.visiblePages == Settings.mainPages)
      settings.search.stringValue = "terminal prefix"
      #expect(settings.visiblePages == [.keyboard])
      settings.openSearchResult()
      #expect(settings.page == .keyboard)
      settings.search.stringValue = "worktrees"
      #expect(settings.visiblePages.isEmpty)
    #else
      #expect(settings.subviews.contains { $0 is NSSearchField })
      #expect(settings.visiblePages == Settings.mainPages)
      settings.search.stringValue = "GitHub"
      #expect(settings.visiblePages == [.sourceControl])
      #expect(!settings.advancedExpanded)
      settings.openSearchResult()
      #expect(settings.page == .sourceControl)
      #expect(settings.targetRow == "GitHub")
      settings.search.stringValue = "Sharing & access"
      #expect(settings.visiblePages == [.access])
      settings.search.stringValue = "keep awake"
      settings.openSearchResult()
      #expect(settings.page == .maintenance)
      #expect(settings.advancedExpanded)
      settings.search.stringValue = "missing setting"
      settings.openSearchResult()
      #expect(settings.visiblePages.isEmpty)
      #expect(settings.page == .maintenance)
    #endif
  }

  #if !FOX_STORE
    @Test func themePreviewUsesSavedTerminalColors() throws {
      let settings = makeSettings()
      settings.select(.appearance)
      #expect(contains(settings, type: AppearanceSample.self))
      settings.change {
        $0.mode = .light
        $0.terminalColors = .dark
      }
      let style = settings.workspace.s
      let data = try JSONEncoder().encode(settings.workspace.p)
      let preferences = try JSONDecoder().decode(Preferences.self, from: data)
      #expect(preferences.terminalColors == .dark)
      #expect(TerminalColors.dark.theme(style).background == 0x15181d)
      #expect(TerminalColors.matchTheme.theme(style).background == style.terminalTheme.background)
      #expect(TerminalColors.light.theme(style).foreground == 0x22262b)
    }

    @Test func missingAgentOffersOnlySetup() throws {
      let settings = makeSettings()
      settings.select(.agents)
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      let agent = try JSONDecoder().decode(SetupAgent.self, from: Data(
        #"{"instanceId":"codex","driver":"codex","displayName":"Codex","installed":false,"enabled":false,"auth":{"status":"unknown"}}"#.utf8))
      settings.agentCards(rows, setupRows: [SetupRow(agent)], statuses: [agent])
      func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
      let all = views(rows)
      #expect(!all.contains { $0 is SettingsSwitch })
      let labels = all.compactMap { ($0 as? NSTextField)?.stringValue }
      let titles = all.compactMap { ($0 as? NSButton)?.title }
      #expect(labels.contains("Not installed"))
      #expect(titles.contains("Set up…"))
      #expect(SetupRow(agent).status == "Not installed")
    }

    @Test func refusedPermissionHasItsOwnAction() throws {
      let app = Application(server: FixtureServer(), live: false)
      let settings = Settings(app.workspace)
      settings.select(.permissions)
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      let remote = try RemoteServer(
        base: URL(string: "https://example.invalid")!, credential: .stored,
        model: .init(instanceId: "test", model: "test"))
      settings.permissionCards(rows, setup: EngineSetup(app, server: remote, local: true),
        notifications: .denied, controls: .init(enabled: true))
      func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
      let labels = views(rows).compactMap { ($0 as? NSButton)?.accessibilityLabel() }
      #expect(labels.contains { $0.contains("Allow") && $0.contains("Notifications") })
      #expect(!labels.contains { $0.contains("Stop") })
    }

    @Test func hostPagesHaveOfflineStates() {
      let settings = makeSettings()
      settings.workspace.connected = false
      for page: Settings.Page in [.maintenance, .learning, .computers, .tools] {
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
      let fixture = FixtureServer(sample: true)
      let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
      var shell = fixture.shell().makeAsyncIterator()
      workspace.update(try #require(try await shell.next()))
      let settings = Settings(workspace)
      let repo = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      if let icon = NSImage(contentsOf: repo.appending(path: "assets/fox/macos/AppIcon.icns")) {
        NSApp.applicationIconImage = icon
      }
      workspace.providers = await FixtureServer(sample: true).providers()
      workspace.commands = [
        Command("App", "Settings", ",") {},
        Command("View", "Search chats and commands", "k") {},
        Command("View", "Changes", "g", [.shift, .command]) {},
        Command("Chat", "Next chat needing attention", ";") {},
        Command("Chat", "Send") {},
      ]
      workspace.connected = false
      workspace.permissions = ["Chat read", "Chat write"]
      let folder = URL(
        filePath: try #require(ProcessInfo.processInfo.environment["FOX_SETTINGS_PICTURES"]))
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let window = NSWindow(
        contentRect: NSRect(origin: .zero, size: settings.idealSize),
        styleMask: .borderless, backing: .buffered, defer: false)
      window.contentView = settings
      func capture(_ view: NSView, _ name: String, _ theme: String) throws {
        window.contentView = view
        let widths = ProcessInfo.processInfo.environment["FOX_JOIN_PICTURES"] == "1"
          ? [900] : [900, 1440, 2560]
        for width in name == "setup" && widths == [900] ? [680] : widths {
          let height = name == "setup" && width == 680 ? 520 : 760
          window.setContentSize(NSSize(width: width, height: height))
          view.needsLayout = true
          view.layoutSubtreeIfNeeded()
          let bitmap = try #require(
            NSBitmapImageRep(
              bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
              bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
              colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
          bitmap.size = view.bounds.size
          view.cacheDisplay(in: view.bounds, to: bitmap)
          if let scene = view as? Workspace {
            for host in scene.panes.values where !host.isHidden {
              guard let term = host.content as? TerminalView, let image = term.offscreenBitmap()
              else { continue }
              var rect = term.convert(term.bounds, to: view)
              rect.origin.y = view.bounds.height - rect.maxY
              NSGraphicsContext.saveGraphicsState()
              NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
              NSImage(cgImage: image, size: rect.size).draw(in: rect)
              NSGraphicsContext.restoreGraphicsState()
            }
          }
          let png = try #require(bitmap.representation(using: .png, properties: [:]))
          try png.write(to: folder.appending(path: "\(name)-\(theme)-\(width).png"))
        }
      }
      let remote = try RemoteServer(
        base: try #require(URL(string: "http://127.0.0.1:15381")),
        credential: .stored, model: FoxModel(instanceId: "devReplay", model: "multi-turn"))
      func decode<T: Decodable>(_ json: String, as _: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
      }
      let prefs: HostPreferences = try decode(
        """
        {"continueThreadsAfterServerUpdate":true,"keepAwakeWhileAgentsWork":true,"terminalHost":false,
         "enableProviderUpdateChecks":true,"autoUpdateProviders":false,"promptSuggestionsEnabled":true,
         "defaultAutoPull":false,"removeAgentCreditsOnMerge":true,"pullRequestMergeMethod":"squash",
         "worktreesDirectory":"","storageCleanup":{"worktreeOnMerge":false,"worktreeOnDelete":true,
         "worktreeUnchanged":false,"worktreeAfterDays":30,"worktreeSettledAfterDays":null}}
        """)
      let join = ProcessInfo.processInfo.environment["FOX_JOIN_PICTURES"] == "1"
      for (theme, look, mode): (String, Look, Mode) in [
        ("light", .fox, .light), ("dark", .fox, .dark), ("oled", .oled, .dark),
      ] where !join || theme != "oled" {
        settings.change {
          $0.look = look
          $0.mode = mode
        }
        let changed: [Settings.Page] = [.general, .agents, .chat, .computers, .permissions, .sourceControl]
        if join { settings.advancedExpanded = false }
        for page in join ? changed : Settings.pages {
          settings.select(page)
          if join && page == .agents,
            let rows = settings.subviews.compactMap({ $0 as? SettingsRows }).first
          {
            let agents: [SetupAgent] = try decode(
              #"[{"instanceId":"codex","driver":"codex","displayName":"Codex","installed":true,"enabled":true,"auth":{"status":"authenticated"}},{"instanceId":"claude","driver":"claudeAgent","displayName":"Claude Code","installed":true,"enabled":true,"auth":{"status":"unauthenticated"},"setup":{"canAuthenticate":true}}]"#)
            #expect(SetupRow(agents[0]).actionTitle == "Manage")
            settings.agentCards(rows, setupRows: agents.map(SetupRow.init))
            let model = AgentSetupModel(server: nil)
            model.agents = agents.map(SetupRow.init)
            model.loaded = true
            model.githubLoaded = true
            model.github = try decode(
              #"{"kind":"github","status":"available","appSignIn":true,"auth":{"status":"unauthenticated"}}"#)
            let setup = NSHostingView(rootView: AgentSetupPage(
              model: model, firstRun: true,
              done: {}, openProject: {}))
            setup.appearance = workspace.appearance
            try capture(setup, "setup", theme)
          }
          if let rows = settings.subviews.compactMap({ $0 as? SettingsRows }).first {
            switch page {
            case .maintenance:
              settings.maintenance(
                rows, remote,
                database: try decode(#"{"databaseBytes":22000000,"reclaimableBytes":1700000}"#),
                report: try decode(
                  #"{"counts":{"removed":4,"kept":2,"failed":0},"bytesFreed":8250000,"finishedAt":"2025-01-01T10:00:00Z"}"#
                ))
              settings.restartPreferences(rows, remote, prefs: prefs)
            case .learning:
              settings.learningPage(
                rows, remote,
                learning: try decode(
                  #"{"mode":"ask","entries":[{"id":"1","name":"run-focussed-tests","projectId":"alpha","status":"kept","baseline":2,"candidate":5,"total":6,"summary":"Run the affected tests after code changes.","removed":"Run the full suite.","added":"Run tests for the files you changed."}]}"#
                ),
                skills: try decode(
                  #"[{"name":"review-patches","description":"Review changes before opening a pull request.","instructions":"Check the diff and run the tests.","projectId":"alpha"}]"#
                ))
            case .computers:
              rows.clear()
              settings.environments(
                rows, remote,
                computers: try decode(
                  #"{"step":{"step":"idle"},"computers":[{"environmentId":"one","label":"Studio Mac","access":"memory","status":"on"}]}"#
                ),
                memory: try decode(
                  #"{"projects":[{"projectId":"alpha","title":"Example project","on":true,"heldBack":2}],"allProjects":false,"computers":[{"environmentId":"one","syncing":false,"offers":[]}]}"#
                ))
              settings.sharing(
                rows, remote,
                clients: try decode(
                  #"[{"sessionId":"1","client":{"label":"This Mac","deviceType":"desktop"},"current":true,"connected":true},{"sessionId":"2","client":{"label":"Phone","deviceType":"mobile"},"current":false,"connected":true}]"#
                ),
                chats: try decode(
                  #"[{"threadId":"1","shareId":"1","title":"Review the build","guestName":null}]"#))
            case .tools:
              settings.toolsPage(
                rows, remote,
                configured: try decode(
                  #"{"mcpServers":[{"name":"documentation","definedBy":"settings","enabled":true}],"skills":[{"name":"review-patches","description":"Review changes before opening a pull request.","enabled":true}]}"#
                ),
                discovered: try decode(
                  #"[{"name":"work-tracker","sources":[{"agent":"Preview"}]}]"#))
            case .chat:
              settings.composerSettings(rows)
            case .worktrees:
              settings.worktreePreferences(rows, remote, prefs: prefs)
            case .sourceControl:
              let fixture = try SourceSettingsFixture()
              let discovery = try await fixture.host.projectSettingsRequest("server.discoverSourceControl", [:])
              let trackers = try await fixture.host.projectSettingsRequest("issueTrackers.list", [:])
              let target = ProjectSettingsState.Target(id: "current", label: "Studio Mac",
                shell: fixture.shell, host: fixture.host, server: fixture.host, permissions: ["settings:write"])
              settings.renderSourceControl(rows, targets: [target], configurations: ["current": .init(settings: [:], managedPolicy: nil)],
                discovery: .success(discovery), issues: .success(trackers))
            case .diagnostics:
              settings.diagnostics(
                rows,
                data: try decode(
                  #"{"retainedSampleCount":42,"topProcesses":[{"name":"Fox server","avgCpuPercent":0.7,"currentRssBytes":281604096},{"name":"Replay","avgCpuPercent":0.3,"currentRssBytes":46137344}]}"#
                ))
            case .scheduling:
              settings.scheduling(
                rows, remote,
                schedules: try decode(
                  """
                  [{"id":"sample-schedule","title":"Summarize workspace changes","prompt":"Summarize new changes",
                  "projectId":"trail","enabled":true,"schedule":{"type":"interval","everyMs":3600000},
                  "workspaceStrategy":{"type":"root"},"modelSelection":{"instanceId":"devReplay","model":"multi-turn"},
                  "runtimeMode":"approval-required","interactionMode":"default","lastRunStatus":"succeeded",
                  "lastRunAt":"2026-01-01T10:00:00Z","runCount":3}]
                  """))
            default: break
            }
          }
          try capture(
            settings,
            page.rawValue.lowercased()
              .replacingOccurrences(of: " & ", with: "-").replacingOccurrences(of: " ", with: "-"),
            theme)
        }
        if join {
          let scene = Workspace(fixture, workspace.p, Tabs(), live: false)
          scene.appearance = workspace.appearance
          scene.providers = workspace.providers
          scene.update(workspace.shell)
          scene.open("chat-0")
          scene.status.stringValue = "This Mac  ·  Connected"
          scene.connected = true
          var transcript = fixture.chat("chat-0").makeAsyncIterator()
          if let update = try await transcript.next() {
            scene.primary?.transcript.accept(update)
            scene.primary?.transcript.flush()
          }
          try capture(scene, "chat-window", theme)
          continue
        }
        for page in WorkLibrary.Page.allCases {
          let library = WorkLibrary(workspace, page)
          if page != .search { library.rows.clear() }
          switch page {
          case .archive:
            library.showArchive(
              try decode(#"[{"id":"a","title":"Offline map size"}]"#), server: remote)
          case .groups:
            let groups: WorkGroups = try decode(
              """
              {"running":1,"limit":4,"computers":[{"environmentId":"b","label":"Studio Mac"}],
               "swarms":[{"swarmId":"g","title":"Compare two camera fixes","leadThreadId":"chat-0",
               "environmentId":"a","workers":[
               {"workerId":"a","title":"Camera transform","provider":"devReplay","environmentId":"a",
                "state":"done","threadId":"chat-2","changedFiles":{"count":2},
                "startedAt":"2026-01-01T10:00:00Z","endedAt":"2026-01-01T10:01:20Z"},
               {"workerId":"b","title":"Camera bounds","environmentId":"b","state":"running"}],
               "race":{"canUndo":false,"availableWorkerIds":["a"]}}]}
              """)
            library.showGroups(groups, remote: remote)
          case .importing:
            library.showCandidates(
              try decode(
                #"[{"path":"/sample/trail-atlas","title":"Trail Atlas","sources":["codex","claudeAgent"],"threadCount":7,"alreadyImported":false}]"#
              ),
              server: remote)
          case .needs:
            library.rows.section("This environment")
            library.rows.item("Pinch to zoom", "Run camera tests?", icon: "bubble.left")
            library.showPairedNeeds(
              try decode(
                #"[{"environmentId":"a","label":"Studio Mac","status":"ready","threads":[{"threadId":"remote-1","title":"Review map export"}]},{"environmentId":"b","label":"Build Mac","status":"unavailable","threads":[]}]"#
              ),
              groups: try decode(#"{"running":0,"limit":4,"swarms":[]}"#))
          case .search: break
          }
          try capture(
            library, page.rawValue.lowercased().replacingOccurrences(of: " ", with: "-"), theme)
        }
        let browser = Browser(workspace.s)
        browser.appearance = workspace.appearance
        browser.address.stringValue = "https://preview.example/build"
        let url = try #require(URL(string: browser.address.stringValue))
        browser.consoleOpen = true
        browser.recordConsole("Preview data is unavailable", from: url, page: url)
        browser.previewError("Could not reach this address.")
        let preview = PaneView(browser, "Preview", workspace.s)
        preview.appearance = workspace.appearance
        try capture(preview, "preview", theme)

        var tabs = Tabs()
        let tab = tabs.open("chat-0")
        let pane = Pane.terminal("chat-0", "sample-terminal")
        tabs.layouts[tab] = Layout.pane(.chat("chat-0"))
          .adding(pane, beside: .chat("chat-0"), down: false)
        let scene = Workspace(fixture, workspace.p, tabs, live: false)
        scene.appearance = workspace.appearance
        scene.providers = workspace.providers
        scene.update(workspace.shell)
        var transcript = fixture.chat("chat-0").makeAsyncIterator()
        if let update = try await transcript.next() {
          scene.primary?.transcript.accept(update)
          scene.primary?.transcript.flush()
        }
        let terminal = try #require(scene.panes[pane]?.content as? TerminalView)
        await withCheckedContinuation { continuation in
          terminal.onTitle = { _ in continuation.resume() }
          terminal.connect(
            FixtureServer().terminal(
              .init(chatID: "chat-0", terminalID: "sample-terminal"),
              size: terminal.terminalSize))
        }
        terminal.onTitle = nil
        try capture(scene, "terminal", theme)
        terminal.disconnect()
      }
    }

    private func containsWebView(_ view: NSView) -> Bool { contains(view, type: Browser.self) }

    private func contains<V: NSView>(_ view: NSView, type: V.Type) -> Bool {
      view is V || view.subviews.contains { contains($0, type: type) }
    }
  #endif

  private func makeSettings() -> Settings {
    NSApplication.shared.setActivationPolicy(.prohibited)
    return Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
  }
}

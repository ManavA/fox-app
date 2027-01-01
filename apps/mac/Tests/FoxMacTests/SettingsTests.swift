import AppKit
import FoxKit
import FoxTerm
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
      frame.setContentSize(NSSize(width: 1080, height: 860))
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
    let bar = try #require(ScopeProbe.choices(settings).first?.superview)
    let choices = ScopeProbe.choices(settings)
    #expect(!choices.isEmpty)
    #expect(!bar.isHidden)
    for choice in choices { #expect(settings.convert(choice.bounds, from: choice).maxX <= settings.bounds.width) }
    settings.select(.sourceControl)
    settings.layoutSubtreeIfNeeded()
    let archive = try #require(lookViews(settings.navigation).compactMap { $0 as? NSTextField }
      .first { $0.stringValue == NativeStrings.text("Archived chats") })
    #expect(archive.frame.width >= ceil(archive.intrinsicContentSize.width))
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.contentView.bounds.minY == 0)
    #expect(settings.navigation.frame.minY >= settings.search.frame.maxY)
    settings.appearanceGalleryOpen = true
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
      settings.search.stringValue = "worktree location"
      #expect(settings.visiblePages == [.worktrees])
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
      #expect(settings.visiblePages == [.computers, .access])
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

@MainActor
enum ScopeProbe {
  static func choices(_ view: NSView) -> [Choice] {
    (view as? Choice).map { [$0] } ?? view.subviews.flatMap(choices)
  }
}

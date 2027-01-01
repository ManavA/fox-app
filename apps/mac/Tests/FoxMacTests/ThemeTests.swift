import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
struct NativeThemeTests {
  @Test(arguments: [Mode.light, .dark])
  func sharedChromeUsesRaisedSelectionAndSoftHairlines(_ mode: Mode) throws {
    var preferences = Preferences()
    preferences.mode = mode
    let style = Style(preferences, offscreen: true)
    let look = preferences.theme(for: mode)
    let colors = try #require(mode == .dark ? look.dark : look.light)
    let shipped = NSColor(rgb: colors.active)
    #expect(style.activeTab == shipped && style.sidebarSelected == shipped)
    #expect(style.activeTab != style.titlebarSurface && style.sidebarSelected != style.sidebar)
    #expect(style.windowLine != style.codeLine)
    #expect(style.composerLine.contrast(with: style.composerSurface) > 1.1)
    #expect(style.sidebarAdditionalSelection != style.sidebarSelected)
    #expect(style.windowLine.contrast(with: style.canvas) < style.line.contrast(with: style.canvas))
    let conversation = Conversation("chat", Draft(preferences), preferences, FixtureServer(), live: false)
    #expect(conversation.composer.layer?.cornerRadius == Measures.composerRadius)
    #expect(conversation.composer.layer?.borderWidth == 0)
    #expect(conversation.composer.layer?.backgroundColor == style.boxFill.cgColor)
    #expect(style.boxFill != style.canvas)
    preferences.appLook = .terminal
    let terminal = Conversation("chat", Draft(preferences), preferences, FixtureServer(), live: false)
    #expect(terminal.composer.layer?.borderWidth == 1 && terminal.composer.layer?.cornerRadius == 0)
    #expect(Measures.hairline(scale: 2) == 0.5)
    #expect(Measures.hairline(scale: 1) == 1)
    #expect(style.chromeFill(selected: true, hovering: true) == style.activeTab)
    #expect(style.chromeFill(selected: false, hovering: true) == style.hover)
    #expect(style.chromeFill(selected: false, hovering: false) == .clear)
    #expect(style.chromeFill(selected: true, hovering: true, pressing: true) == style.pressed)
  }

  @Test func workspaceWordmarkOpensHomeWithoutDuplicatingTheDraft() throws {
    let app = Application(server: FixtureServer(), live: false)
    defer { app.main.close() }
    let workspace = app.workspace
    workspace.update(.init(
      projects: [.init(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [.init(id: "distance", projectID: "trail", title: "Fix the distance function",
        status: .idle, updatedAt: .distantPast)]))
    workspace.open("distance")
    let home = workspace.sidebarName
    #expect(home.title == "Fox")
    #expect(home.accessibilityRole() == .link)
    #expect(home.becomeFirstResponder())
    home.performClick(nil)
    let draft = try #require(workspace.focused)
    #expect(draft.isHero)
    #expect(draft.draft.newChat?.projectID == "trail")
    home.performClick(nil)
    #expect(workspace.focused === draft)
  }

  @Test func collapsedProjectCountOnlyIncludesHiddenChats() {
    var preferences = Preferences()
    preferences.boringSidebarEnabled = true
    let sidebar = SourceList(Style(preferences))
    let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    sidebar.opened = [trail.id]
    let chats = [
      Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
        status: .idle, updatedAt: .distantPast),
      Chat(id: "tests", projectID: trail.id, title: "Check both argument orders",
        status: .idle, updatedAt: .distantPast),
    ]
    sidebar.update(.init(projects: [trail], chats: chats), "distance")
    #expect(sidebar.entries.first { $0.project?.id == trail.id }?.countLabel == nil)
    sidebar.toggleProject(trail.id)
    #expect(sidebar.entries.first { $0.project?.id == trail.id }?.countLabel == "1")
    #expect(sidebar.entries.contains { $0.chat?.id == "distance" })
    #expect(!sidebar.entries.contains { $0.chat?.id == "tests" })
  }

  @Test func paperUpdatesTheWindowAndSettingsInDarkMode() throws {
    _ = NSApplication.shared
    let application = Application(server: FixtureServer(), live: false)
    let window = application.main
    defer { window.close() }
    let settings = Settings(application.workspace)
    let preferences = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 720, height: 608),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    preferences.isReleasedWhenClosed = false
    defer { preferences.close() }
    application.preferences = preferences
    preferences.contentView = settings

    var value = Preferences()
    value.mode = .dark
    application.workspace.apply(value)
    #expect(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
    #expect(preferences.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
    application.workspace.layoutSubtreeIfNeeded()
    #expect(application.workspace.bar.contentInsets.top == 0)
    #expect(application.workspace.bar.contentView.bounds.minY == 0)
    value.mode = .system
    value.look = .paper
    application.workspace.apply(value)
    #expect(window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua)
    #expect(preferences.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua)
    #expect(preferences.titlebarAppearsTransparent)
    #expect(preferences.backgroundColor == application.workspace.s.sidebar)
    preferences.contentView = Welcome(application.workspace.s)
    #expect(preferences.titlebarAppearsTransparent)
    #expect(preferences.backgroundColor == application.workspace.s.canvas)
  }

  @Test func aSheetAndTheChatMenuFollowTheTheme() throws {
    let app = Application(server: FixtureServer(), live: false, window: QuietWindow.main())
    defer { app.main.close() }
    let w = app.workspace
    w.update(ShellState(projects: [.init(id: "project", name: "Project", path: "/sample/project")],
      chats: [.init(id: "chat", projectID: "project", title: "Chat", status: .idle, updatedAt: .distantPast)]))
    var value = Preferences()
    value.mode = .dark
    w.apply(value)
    func looks() throws -> [NSAppearance.Name?] {
      GeneralDialog.ask(w.s, title: "Delete chat?", message: "", symbol: "trash", hue: .red, buttons: [("Cancel", .cancel)]) { _ in }.present(on: app.main)
      let sheet = try #require(app.main.attachedSheet)
      app.main.endSheet(sheet)
      let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "chat" })
      return [sheet.effectiveAppearance, w.sidebar.contextMenu(row).appearance].map { $0?.bestMatch(from: [.aqua, .darkAqua]) }
    }
    #expect(try looks() == [.darkAqua, .darkAqua])
    value.mode = .system
    value.look = .paper
    w.apply(value)
    #expect(try looks() == [.aqua, .aqua])
  }

  @Test func irisSwitchRepaintsAnOpenTerminalSplit() throws {
    _ = NSApplication.shared
    let app = Application(server: FixtureServer(), live: false)
    defer { app.main.close() }
    let workspace = app.workspace
    workspace.update(
      ShellState(
        projects: [.init(id: "project", name: "Project", path: "/sample/project")],
        chats: [
          .init(
            id: "chat", projectID: "project", title: "Chat", status: .idle, updatedAt: .distantPast)
        ]))
    workspace.open("chat")
    let id = try #require(workspace.tabs.active)
    let pane = Pane.terminal("chat", "terminal")
    let layout = try #require(workspace.tabs.layout)
    workspace.tabs.layouts[id] = layout.adding(pane, beside: .chat("chat"), down: false)
    workspace.displayTab()
    let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)

    var value = Preferences()
    value.look = try #require(Look(rawValue: "iris"))
    value.mode = .light
    workspace.apply(value)
    let lightCanvas = workspace.s.canvas
    let lightTerminal = terminal.theme.background
    value.mode = .dark
    workspace.apply(value)

    #expect(workspace.panes[pane]?.content === terminal)
    #expect(workspace.s.canvas != lightCanvas)
    #expect(workspace.layer?.backgroundColor == workspace.s.canvas.cgColor)
    #expect(workspace.primary?.layer?.backgroundColor == workspace.s.canvas.cgColor)
    #expect(terminal.theme.background == workspace.s.terminalTheme.background)
    #expect(terminal.theme.background != lightTerminal)
    #expect(app.main.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
  }

  @Test func commandPaletteFitsWholeRowsAndSelectsTheFirst() throws {
    _ = NSApplication.shared
    let app = Application(server: FixtureServer(), live: false)
    defer { app.main.close() }
    let workspace = app.workspace
    workspace.setFrameSize(NSSize(width: 1440, height: 900))
    workspace.update(
      ShellState(
        chats: (1...16).map {
          .init(
            id: "chat-\($0)", projectID: "project", title: "Chat \($0)",
            status: .idle, updatedAt: .distantPast)
        }))
    workspace.showPalette()
    let palette = try #require(workspace.palette)
    palette.field.stringValue = "Chat"
    palette.search?("Chat")
    for size in [NSSize(width: 1440, height: 900), NSSize(width: 700, height: 530)] {
      workspace.setFrameSize(size)
      workspace.layoutSubtreeIfNeeded()
      #expect(palette.frame.width == Overlay.width)
      #expect(abs(palette.frame.midX - workspace.bounds.midX) <= 1)
      let visible = palette.table.visibleRect
      let rows = palette.table.rows(in: visible)
      #expect(rows.length >= 4 && palette.frame.maxY <= size.height - 24)
      #expect(visible.contains(palette.table.rect(ofRow: NSMaxRange(rows) - 1)))
      #expect(palette.table.selectedRow == 0)
      let first = try #require(palette.table.view(atColumn: 0, row: 0, makeIfNecessary: true))
      #expect(pageViews(first).contains { $0.layer?.backgroundColor == workspace.s.overlayChosen.cgColor })
    }
  }

  @Test func sidebarActionsAlignAndTheTabButtonStaysVisible() throws {
    _ = NSApplication.shared
    var preferences = Preferences()
    preferences.boringSidebarEnabled = true
    let app = Application(server: FixtureServer(), live: false)
    app.workspace.apply(preferences)
    defer { app.main.close() }
    let workspace = app.workspace
    workspace.update(
      ShellState(
        projects: [.init(id: "project", name: "Trail Map", path: "/sample/trail")],
        chats: (0..<7).map {
          .init(
            id: "chat-\($0)", projectID: "project", title: "Chat \($0)",
            status: .done, updatedAt: .distantPast)
        }))
    for chat in workspace.shell.chats { workspace.open(chat.id) }
    for width: CGFloat in [1440, 800, 700, 500] {
      workspace.setFrameSize(NSSize(width: width, height: 800))
      workspace.layoutSubtreeIfNeeded()
      let lastTabButton: ActionButton
      if workspace.compactTabs.isHidden {
        #expect(workspace.newTab.accessibilityLabel() == "New tab")
        #expect(!workspace.newTab.isHiddenOrHasHiddenAncestor)
        #expect(workspace.newTab.frame.minX == workspace.bar.frame.maxX + 4)
        lastTabButton = workspace.undoClose.isHidden ? workspace.newTab : workspace.undoClose
      } else {
        #expect(!workspace.compactTabs.isHiddenOrHasHiddenAncestor)
        #expect(workspace.compactTabMenu().item(withTitle: "New tab")?.submenu != nil)
        lastTabButton = workspace.compactTabs
      }
      let controls = [workspace.projectMenu, workspace.foxMenu, workspace.moreChrome, workspace.split]
        .filter { !$0.isHidden && abs($0.frame.minY - lastTabButton.frame.minY) < 1 }
      if let first = controls.map(\.frame.minX).min() {
        #expect(lastTabButton.frame.maxX <= first)
      }
      #expect(!workspace.subviews.contains { $0.accessibilityLabel() == "Split with Terminal" })
    }
    workspace.setFrameSize(NSSize(width: 1440, height: 800))
    workspace.layoutSubtreeIfNeeded()
    let actions = workspace.rail.subviews.compactMap { $0 as? NSButton }
      .filter { ["New chat", "Add project"].contains($0.accessibilityLabel() ?? "") }
    #expect(actions.count == 2)
    #expect(workspace.sidebarQuery.superview === workspace.rail)
    #expect(workspace.sidebarFilter.superview === workspace.rail)
    let columns = try actions.map { action in
      let icon = try #require(action.subviews.compactMap { $0 as? NSImageView }.first)
      let label = try #require(action.subviews.compactMap { $0 as? NSTextField }.first)
      return [action.frame.minX + icon.frame.minX, action.frame.minX + label.frame.minX]
    }
    let actionColumns = try #require(columns.first)
    #expect(Set(columns).count == 1)
    workspace.flipProjects()
    let sidebar = workspace.sidebar
    for row in [
      try #require(sidebar.entries.firstIndex { $0.project != nil }),
      try #require(sidebar.entries.firstIndex { $0.chat != nil }),
    ] {
      let cell = try #require(sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
      cell.layoutSubtreeIfNeeded()
      let rowAction = cell.subviews.compactMap { $0 as? SidebarAction }.first
      let label = try #require(
        rowAction?.label ?? cell.subviews.compactMap { $0 as? NSTextField }.first)
      if let rowAction {
        let icon = try #require(rowAction.subviews.compactMap { $0 as? NSImageView }.first { $0.image != nil })
        #expect(icon.convert(.zero, to: workspace.rail).x == actionColumns[0])
        #expect(label.convert(.zero, to: workspace.rail).x - actionColumns[1] == 0)
      } else {
        #expect(cell.subviews.compactMap { $0 as? NSImageView }.isEmpty)
        #expect(label.convert(.zero, to: workspace.rail).x == actionColumns[1])
      }
    }
    #expect(!workspace.rail.subviews.contains { ($0 as? NSTextField)?.stringValue == "Chats" })
  }

  @Test func themePickerShowsSelectionAndAppliesIt() throws {
    _ = NSApplication.shared
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.page = .appearance
    settings.appearanceGalleryOpen = true
    settings.render()
    func controls(_ view: NSView) -> [NSView] {
      [view] + view.subviews.flatMap(controls)
    }
    func card(_ name: String) throws -> AppearanceCard {
      try #require(controls(settings).compactMap { $0 as? AppearanceCard }.first {
        $0.accessibilityLabel() == name
      })
    }
    func mode(_ name: String) throws -> AppearanceCard {
      try #require(controls(settings).compactMap { $0 as? AppearanceCard }.first { $0.accessibilityLabel() == name })
    }
    #expect(try card(Look.fox.label).state == .on)
    let paper = try card(Look.paper.label)
    #expect(paper.isEnabled)
    paper.performClick(nil)
    #expect(workspace.p.look == .paper)
    #expect(try card(Look.paper.label).state == .on)
    #expect(try mode("System").accessibilityValue() as? Int == 1)
    #expect(try mode("Dark").isEnabled)
    try mode("Dark").performClick(nil)
    #expect(workspace.p.mode == .dark)
    #expect(!workspace.s.dark)
    #expect(try mode("Dark").accessibilityValue() as? Int == 1)
  }

  @Test func themeSearchFindsEveryThemeByName() {
    _ = NSApplication.shared
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.page = .appearance
    settings.appearanceGalleryOpen = true
    settings.render()
    func names(_ view: NSView) -> [String] {
      ((view as? AppearanceCard)?.accessibilityLabel()).map { [$0] } ?? view.subviews.flatMap(names)
    }
    for look in Look.allCases {
      settings.themeSearch.stringValue = look.label.lowercased()
      settings.controlTextDidChange(
        Notification(name: NSControl.textDidChangeNotification, object: settings.themeSearch))
      let found = settings.themeGallery().map(names) ?? []
      #expect(found.contains(look.label), "\(look.label): \(found)")
      #expect(found.count < Look.allCases.count, "\(look.label) filters the list")
    }
  }
}

extension NativeThemeTests {
  @Test func hoverIsVisibleAndWeakerThanTheActiveColor() {
    for appLook in [AppLook.standard, .terminal] {
      for look in Look.allCases {
        for mode in [Mode.light, .dark] {
          var p = Preferences()
          p.appLook = appLook
          p.look = look
          p.mode = mode
          let s = Style(p, offscreen: true)
          let name = "\(look.label), \(mode.rawValue), \(appLook.rawValue)"
          for (place, surface) in [("side list", s.sidebar), ("tabs", s.titlebarSurface)] {
            let hover = s.hover.contrast(with: surface), active = s.activeTab.contrast(with: surface)
            #expect(hover >= 1.08, "\(name), \(place), hover: \(hover)")
            #expect(active >= 1.19, "\(name), \(place), active: \(active)")
            #expect(active / hover >= 1.08, "\(name), \(place), active over hover: \(active / hover)")
          }
          let menuHover = s.overlayHover.contrast(with: s.overlaySurface)
          let menuActive = s.overlayChosen.contrast(with: s.overlaySurface)
          #expect(menuHover >= 1.08, "\(name), menu, hover: \(menuHover)")
          #expect(menuActive / menuHover >= 1.08, "\(name), menu, active over hover: \(menuActive / menuHover)")
        }
      }
    }
  }

  @Test func anActiveTabKeepsItsColorUnderThePointer() throws {
    let s = Style(Preferences(), offscreen: true)
    for active in [true, false] {
      let tab = WorkspaceTab(Workspace(FixtureServer(), Preferences(), Tabs(), live: false), "chat")
      tab.bind(s, name: "Chat", active: active, count: 1, tooltip: "", symbol: nil, tint: s.text, status: nil, muted: false)
      tab.button.interaction?(true, false)
      #expect(tab.layer?.backgroundColor == (active ? s.activeTab : s.hover).cgColor)
    }
  }

  @Test(arguments: [Mode.light, .dark])
  func readableTextAndIcons(_ mode: Mode) throws {
    for look in Look.allCases {
      var p = Preferences()
      p.look = look
      p.mode = mode
      let s = Style(p, offscreen: true)
      let name = "\(look.label), \(mode.rawValue)"
      func check(_ role: String, _ text: NSColor, _ background: NSColor, _ minimum: CGFloat = 4.5) {
        let ratio = text.contrast(with: background)
        #expect(ratio >= minimum, "\(name), \(role): \(ratio)")
      }
      let conversation = Conversation("chat", Draft(p), p, FixtureServer(), live: false)
      let chooser = conversation.chooseAgent
      #expect(chooser.isEnabled)
      let chooserInk = try #require(
        chooser.attributedTitle.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
      let hintInk = try #require(conversation.hint.textColor)
      let composerColor = try #require(
        conversation.composer.layer?.backgroundColor.flatMap(NSColor.init(cgColor:)))
      #expect(chooserInk == s.muted.readable(on: [composerColor], minimum: 4.55))
      check("choose agent", chooserInk, composerColor)
      check("composer hint", hintInk, composerColor)
      check("active tab", s.text, s.activeTab)
      for surface in [s.titlebarSurface, s.canvas] { check("active tab shape", s.activeTab, surface, 1.19) }
      for surface in [s.sidebar, s.canvas] { check("selected row shape", s.sidebarSelected, surface, 1.19) }
      check("inactive tab", s.muted, s.titlebarSurface)
      check("focus indicator", s.accent, s.sidebar, 3)
      check("header icon", s.muted, s.titlebarSurface, 3)
      for background in [s.hover, s.pressed] {
        check("interactive tab", s.muted, background)
        check("interactive icon", s.text, background, 3)
      }
      do {
        let renderedSidebar = s.sidebar
        check("sidebar title", s.sidebarText, renderedSidebar)
        check("sidebar muted text", s.sidebarMuted, renderedSidebar)
        check("sidebar icon", s.sidebarMuted, renderedSidebar, 3)
        check("sidebar logo", s.logoInk, renderedSidebar, 3)
      }
      check("sidebar hover title", s.sidebarText, s.hover)
      check("sidebar hover muted text", s.sidebarMuted, s.hover)
      for background in [s.canvas, s.panel, s.sidebar] {
        check("focused pane border", s.accent, background, 3)
      }
      var terminalBackgrounds = [s.terminalTheme.background]
      #if !FOX_STORE
        terminalBackgrounds = TerminalColors.allCases.map { $0.theme(s).background }
      #endif
      for terminal in terminalBackgrounds {
        for surface in [s.canvas, s.panel, NSColor(rgb: Int(terminal))] {
          check("focused terminal border", s.paneFocusInk(terminalBackground: terminal), surface, 3)
        }
      }
      for background in [s.canvas, s.panel, s.raised, s.sidebar, s.sidebarSelected, s.hover, s.pressed, composerColor] {
        check("agent logo", s.logoInk, background, 3)
      }
      s.appearance?.performAsCurrentDrawingAppearance {
        for surface in [NSColor.controlBackgroundColor, NSColor.windowBackgroundColor] {
          if let color = surface.usingColorSpace(.sRGB) {
            check("agent logo on native control", s.logoInk, color, 3)
          }
        }
      }
      check("active tab close icon", s.muted, s.activeTab, 3)
      check("selected sidebar title", s.sidebarText, s.sidebarSelected)
      check("selected sidebar muted text", s.sidebarMuted, s.sidebarSelected)
      check("additional sidebar selection title", s.sidebarText, s.sidebarAdditionalSelection)
      check("additional sidebar selection metadata", s.sidebarMuted, s.sidebarAdditionalSelection)
      check("message text", s.text, s.message)
      check("button text on accent", s.onAccent, s.accent)
      check("button text on accent hover", s.onAccent, s.sendHover)
      check("inline code", s.inlineCode, s.inlineCodeSurface)
      check("linked inline code", s.inlineLink, s.inlineCodeSurface)
      check("selected sidebar hover title", s.sidebarText, s.pressed)
      check("selected sidebar hover muted text", s.sidebarMuted, s.pressed)
      check("bubble link", s.accent, s.message)
      check("transcript link", s.accent, s.canvas)
      check("approval command", s.approvalCodeInk, s.approvalCodeSurface)
      check("code label", s.codeMuted, s.codeBackground)
      check("code button hover", s.codeMuted, s.hover, 3)
      check("code button pressed", s.codeMuted, s.pressed, 3)
      for background in [s.codeBackground, s.canvas, s.panel] {
        for (role, color) in s.code { check("code \(role)", color, background) }
        check("added code", s.codeAdded, background)
        check("removed code", s.codeRemoved, background)
      }
      let terminal = s.terminalTheme
      for (index, rgb) in ([terminal.foreground] + (terminal.ansi ?? [])).enumerated() {
        let text = NSColor(rgb: Int(rgb))
        check("terminal color \(index)", text, NSColor(rgb: Int(terminal.background)))
        check("selected terminal color \(index)", text, NSColor(rgb: Int(terminal.selection)))
      }
      check(
        "terminal cursor", NSColor(rgb: Int(terminal.cursor)),
        NSColor(rgb: Int(terminal.background)), 3)
    }
  }

  @Test func savedThemesAndDesktopHandoff() throws {
    let decoder = JSONDecoder()
    for (name, look): (String, Look) in [
      ("Fox", .fox), ("OLED", .oled), ("Paper", .paper), ("Terminal", .terminal),
    ] {
      #expect(try decoder.decode(Look.self, from: Data("\"\(name)\"".utf8)) == look)
    }
    #if !FOX_STORE
      let legacy = DesktopHandoff(
        settings: nil,
        storage: [
          "t3code:theme": "t3-chat-dark", "t3code:theme-follow-system": "true",
        ]
      ).preferences(Preferences())
      #expect(legacy.look.id == "t3-chat")
      #expect(legacy.mode == .system)
      let classic = DesktopHandoff(
        settings: nil,
        storage: [
          "t3code:theme": "dark", "t3code:theme-follow-system": "false",
        ]
      ).preferences(Preferences())
      #expect(classic.look.id == "fox-t3-code")
      #expect(classic.mode == .dark)
    #endif
    for look in Look.allCases {
      let data = try JSONEncoder().encode(look)
      #expect(try decoder.decode(Look.self, from: data) == look)
      for mode in Mode.allCases {
        #if !FOX_STORE
          let handoff = DesktopHandoff(
            settings: nil,
            storage: [
              "t3code:theme": look.id, "t3code:theme-appearance-mode": mode.rawValue.lowercased(),
            ])
          let value = handoff.preferences(Preferences())
          #expect(value.look == look)
          #expect(value.mode == mode)
        #endif
        var p = Preferences()
        p.look = look
        p.mode = mode
        let day = Style(p, offscreen: true, systemDark: false)
        let night = Style(p, offscreen: true, systemDark: true)
        if mode == .system && look.hasModes {
          #expect(!day.dark && night.dark)
        } else {
          #expect(day.dark == night.dark)
          if !look.hasModes { #expect(day.dark == (look.light == nil)) }
        }
      }
    }
  }
}

extension NativeThemeTests {
  @Test(arguments: ["sh", "bash", "zsh", "shell", "console", "fish"])
  func shellColors(_ language: String) throws {
    let source = #"git diff --check "$HOME" ./src/app.ts | grep 'error' # result"#
    let style = Style(Preferences(), offscreen: true)
    let value = style.highlight(source, language: language)
    let command = try #require(
      value.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
    for (word, role) in [
      ("git", "function"), ("diff", "keyword"), ("--check", "attribute"), ("'", "string"),
      ("$HOME", "variable"), ("./src/app.ts", "type"), ("|", "operator"), ("# result", "comment"),
    ] {
      let range = (source as NSString).range(of: word)
      #expect(
        value.attribute(.foregroundColor, at: range.location, effectiveRange: nil) as? NSColor
          == style.code[role])
    }
    #expect(command == style.code["function"])
  }

  @Test(arguments: [CGFloat(1), CGFloat(2)])
  func tableAlignmentAndInlineCode(_ scale: CGFloat) throws {
    let style = Style(Preferences(), offscreen: true)
    let value = style.rich(
      .init(
        id: "table", role: .assistant,
        text:
          "Result follows.\n\n| Call | Result | Name | Note |\n| --- | --- | --- | ---: |\n| `distance()` | 5 | Map | Passed |",
        createdAt: .distantPast), tableRule: 1 / scale)
    for (word, alignment) in [
      ("Result", NSTextAlignment.right), ("5", .right), ("Map", .left), ("Note", .right),
    ] {
      let range = (value.string as NSString).range(of: word, options: .backwards)
      let paragraph = try #require(
        value.attribute(.paragraphStyle, at: range.location, effectiveRange: nil)
          as? NSParagraphStyle)
      #expect(paragraph.alignment == alignment)
      let block = try #require(paragraph.textBlocks.first)
      #expect(block.width(for: .border, edge: .minX) == 0)
      #expect(block.width(for: .border, edge: .maxX) == 0)
      #expect(block.width(for: .border, edge: .minY) == 0)
      let last = (block as? NSTextTableBlock)?.startingRow == 1
      #expect(block.width(for: .border, edge: .maxY) == (last ? 0 : 1 / scale))
    }
    let firstCell = (value.string as NSString).range(of: "Call")
    let paragraph = try #require(
      value.attribute(.paragraphStyle, at: firstCell.location, effectiveRange: nil)
        as? NSParagraphStyle)
    let block = try #require(paragraph.textBlocks.first)
    #expect(block.width(for: .padding, edge: .minX) == 0)
    #expect(block.width(for: .padding, edge: .minY) > 5)
    let inline = (value.string as NSString).range(of: "distance()")
    #expect(
      value.attribute(.backgroundColor, at: inline.location, effectiveRange: nil) as? NSColor
        == style.inlineCodeSurface)
  }

  @Test func inlineCommandsAndPathsUseTheThemeSyntaxColors() throws {
    var preferences = Preferences()
    preferences.look = try #require(Look(rawValue: "fox-tokyo-night"))
    preferences.mode = .dark
    let style = Style(preferences, offscreen: true)
    let value = style.rich(
      .init(
        id: "code", role: .assistant,
        text: """
          Run `git diff 'clean' 42` in `Sources/file.swift`.
          See `Math.abs(a - b)`, `origin/main`, `z-ai/glm-5.3`, `patches/subdir/`, and `/sample/My Docs/file.swift`.
          """,
        createdAt: .distantPast))
    func ink(_ word: String, options: NSString.CompareOptions = []) throws -> NSColor {
      let range = (value.string as NSString).range(of: word, options: options)
      try #require(range.location != NSNotFound)
      return try #require(
        value.attribute(.foregroundColor, at: range.location, effectiveRange: nil) as? NSColor)
    }
    #expect(try ink("git") == style.code["property"]?.readable(on: [style.inlineCodeSurface]))
    #expect(
      try ink("'clean'")
        == style.code["string"]?.readable(on: [style.inlineCodeSurface]))
    #expect(try ink("42") == style.code["number"]?.readable(on: [style.inlineCodeSurface]))
    #expect(try ink("file.swift") == style.fileInk)
    let rendered = TranscriptText()
    _ = rendered.bind(value, width: 420)
    let chip = (value.string as NSString).range(of: "Math.abs(a - b)").location
    let storage = try #require(rendered.textStorage)
    #expect(storage.attribute(.backgroundColor, at: chip, effectiveRange: nil) == nil)
    #expect(storage.attribute(.transcriptChip, at: chip, effectiveRange: nil) as? NSColor == style.inlineCodeSurface)
    #expect(storage.string == value.string)

    var paths = [String]()
    value.enumerateAttribute(.link, in: NSRange(location: 0, length: value.length)) { link, _, _ in
      if let url = link as? URL, let file = TranscriptFileLink(url: url) { paths.append(file.path) }
    }
    #expect(paths == ["Sources/file.swift", "/sample/My Docs/file.swift"])
    #expect(value.attribute(.attachment, at: (value.string as NSString).range(of: "\u{FFFC}").location, effectiveRange: nil) is NSTextAttachment)
    for value in ["Math.abs(a - b)", "origin/main", "z-ai/glm-5.3", "patches/subdir/"] {
      #expect(try ink(value) == style.inlineCode)
    }
  }

  @Test func scrollbarsOnlyForOverflowAndAlwaysOverlay() {
    let scroll = OverlayScroll(frame: NSRect(x: 0, y: 0, width: 200, height: 100))
    let document = NSView(frame: NSRect(x: 0, y: 0, width: 190, height: 100))
    scroll.documentView = document
    scroll.fitScrollers(horizontal: true, vertical: true)
    #expect(!scroll.hasHorizontalScroller && !scroll.hasVerticalScroller)
    document.setFrameSize(NSSize(width: 260, height: 160))
    scroll.fitScrollers(horizontal: true, vertical: true)
    #expect(scroll.hasHorizontalScroller && scroll.hasVerticalScroller)
    scroll.scrollerStyle = .legacy
    NotificationCenter.default.post(
      name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
    #expect(scroll.scrollerStyle == .overlay)
    #expect(scroll.contentSize == NSSize(width: 200, height: 100))
  }

  @Test func userBubbleHugsShortTextAndCapsLongText() {
    let style = Style(Preferences(), offscreen: true)
    let row = MessageRow()
    for (text, short) in [
      ("Looks good", true), (String(repeating: "A longer message. ", count: 50), false),
    ] {
      let width: CGFloat = 600
      _ = row.bind(
        .init(id: "prompt", role: .user, text: text, createdAt: .distantPast),
        width: width, style: style, open: false, answer: nil, agent: "", root: nil,
        proposal: nil, groupCount: nil, showGroup: false, toggleGroup: {}, failure: nil,
        toggle: {}, respond: { _ in })
      let bubble = row.subviews[0].frame
      let column = width - 2 * Measures.chatInset(for: width)
      #expect(bubble.maxX == Measures.chatInset(for: width) + column)
      #expect(short ? bubble.width < 140 : bubble.width == floor(column * 0.75))
    }
  }
}

extension NativeThemeTests {
  @Test(arguments: [
    ("typescript", "interface Task { label: string }; Math.abs(-2)", "Math", "type"),
    ("javascript", "const item = { value: 3 }; item.value", "value", "property"),
    ("swift", "let number: Int = 0", "Int", "type"),
    ("python", "if True:\n    print('yes')", "print", "function"),
    ("rust", "let n: u16 = 0;", "u16", "type"),
    ("go", "package main", "package", "keyword"),
    ("json", #"{"done":true}"#, "\"done\"", "property"),
    ("html", #"<a href="/files">Files</a>"#, "href", "attribute"),
    ("css", ".item { color: red; }", "color", "property"),
    ("yaml", "name: Trail Map", "name", "property"),
    ("markdown", "# Getting started", "#", "keyword"),
  ])
  func languageColors(_ language: String, _ source: String, _ word: String, _ role: String) throws {
    let style = Style(Preferences(), offscreen: true)
    let value = style.highlight(source, language: language)
    let index = (source as NSString).range(of: word).location
    #expect(value.string == source)
    #expect(
      value.attribute(.foregroundColor, at: index, effectiveRange: nil) as? NSColor
        == style.code[role])
  }

  @Test func providerAndModelArtworkRendersInBothAppearances() throws {
    for (key, artwork) in ProviderLogo.artwork {
      for mode: Mode in [.light, .dark] {
        var preferences = Preferences()
        preferences.mode = mode
        let style = Style(preferences, offscreen: true)
        let data: Data
        switch artwork {
        case .svg(let light, let night):
          let svg = style.dark ? night ?? light : light
          data = Data(svg.replacingOccurrences(of: "FOX_LOGO_INK", with: "#777777").utf8)
        case .png(let encoded):
          data = try #require(Data(base64Encoded: encoded))
        }
        let source = try #require(NSImage(data: data), "Invalid artwork for \(key)")
        #expect(source.size.width > 0 && source.size.height > 0)
        let image = ProviderLogo.image(key, name: "Agent", ink: style.logoInk, dark: style.dark)
        #expect(image.size == NSSize(width: 16, height: 16))
        let bitmap = try #require(image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)))
        let hasInk = (0..<bitmap.pixelsHigh).contains { y in
          (0..<bitmap.pixelsWide).contains { x in
            (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.5
          }
        }
        #expect(hasInk, "\(key), \(mode.rawValue)")
      }
    }
    #expect(ProviderLogo.key(driver: "codex", model: "gpt-6.2-sol") == "openai")
    #expect(ProviderLogo.key(driver: "antigravity", model: "gemini-3.1-pro") == "gemini")
    #expect(ProviderLogo.key(driver: "openaiCompatible", vendor: "deepseek") == "deepseek")
    #expect(ProviderLogo.key(driver: "cursor", model: "x-ai/grok-4") == "grok")
    let model = try JSONDecoder().decode(
      Provider.Model.self, from: Data(#"{"slug":"gpt-6.2-sol","name":"GPT-6.2 Sol"}"#.utf8))
    #expect(model.triggerName(driver: "codex") == "6.2 Sol")
    let style = Style(Preferences())
    let fallback = style.providerIcon(driver: "custom", name: "Local")
    let mark = ProviderLogo.view(fallback, standaloneName: "Local")
    #expect(mark.isAccessibilityElement() && mark.accessibilityLabel() == "Local")
    #expect(mark.toolTip == "Local")
    #expect(!ProviderLogo.view(fallback).isAccessibilityElement())
  }

  @Test func composerShowsOneAgentChoiceAndFillsSend() async throws {
    let fixture = FixtureServer(sample: true)
    let conversation = Conversation(
      "chat-0", Draft(Preferences()), Preferences(), fixture, live: false)
    #expect(!conversation.chooseAgent.isHidden)
    #expect(conversation.modelControl.isHidden)
    let catalog = await fixture.providers()
    let provider = try #require(catalog.first { !$0.models.isEmpty })
    let model = try #require(provider.models.first)
    conversation.configureModels(catalog, nil)
    #expect(conversation.chooseAgent.isHidden)
    #expect(!conversation.modelControl.isHidden)
    #expect(conversation.modelControl.title == "Choose a model")
    conversation.configureModels(
      catalog, FoxModel(instanceId: provider.instanceId, model: model.slug))
    #expect(conversation.modelControl.title == "Replay Low")
    #expect(conversation.modelPicker().baseCatalog.first?.title == provider.title)
    #expect(conversation.currentModel?.options.contains { $0.role == "reasoning" } == true)
    #expect(!conversation.send.isEnabled)
    conversation.draft.text = "Run the tests"
    conversation.refresh()
    #expect(conversation.send.isEnabled)
    #expect(conversation.send.layer?.backgroundColor == conversation.s.accent.cgColor)
    #expect(conversation.send.layer?.cornerRadius == Measures.sendSize / 2)
    conversation.send.interaction?(true, false)
    let hover = conversation.send.layer?.backgroundColor
    #expect(hover != conversation.s.accent.cgColor)
    conversation.send.highlight(true)
    #expect(conversation.send.layer?.backgroundColor != hover)
    #expect(conversation.send.layer?.borderWidth == 0)
    conversation.send.highlight(false)
    #expect(conversation.send.layer?.borderWidth == Measures.hairline(in: nil))
    #expect(conversation.send.layer?.backgroundColor == conversation.s.accent.cgColor)
  }
}

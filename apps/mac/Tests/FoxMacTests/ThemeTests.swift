import AppKit
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct NativeThemeTests {
  @Test func paperUpdatesTheWindowAndSettingsInDarkMode() throws {
    _ = NSApplication.shared
    let application = Application(server: FixtureServer(), live: false)
    let window = application.main
    defer { window.close() }
    let settings = Settings(application.workspace)
    let preferences = NSWindow()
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
  }
  @Test func themePickerShowsSelectionAndAppliesIt() throws {
    _ = NSApplication.shared
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.page = .appearance
    settings.render()
    func controls(_ view: NSView) -> [NSView] {
      [view] + view.subviews.flatMap(controls)
    }
    let picker = try #require(controls(settings).compactMap { $0 as? ThemePicker }.first)
    #expect(picker.selectedItem?.representedObject as? String == Look.fox.id)
    #expect(picker.itemArray.filter { $0.image != nil }.count == Look.allCases.count)
    let paper = try #require(picker.itemArray.first { $0.representedObject as? String == Look.paper.id })
    picker.menu?.update()
    #expect(paper.isEnabled)
    picker.select(paper)
    _ = picker.sendAction(picker.action, to: picker.target)
    #expect(workspace.p.look == .paper)
    let mode = try #require(controls(settings).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Mode"
    })
    #expect(!mode.isEnabled)
    #expect(mode.titleOfSelectedItem == "Light")
    #expect(mode.toolTip == "This theme is always light.")
  }

}

extension NativeThemeTests {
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
      check("active tab", s.text, s.panel)
      check("inactive tab", s.muted, s.sidebar)
      check("tab edge", s.tabEdge, s.sidebar, 3)
      check("header icon", s.text, s.sidebar, 3)
      for background in [s.hover, s.pressed] {
        check("interactive tab", s.muted, background)
        check("interactive icon", s.text, background, 3)
      }
      for desktop in [0, 0xffffff] {
        let renderedSidebar = s.sidebar.mixed(
          toward: NSColor(rgb: desktop), amount: 1 - s.sidebarOpacity)
        check("sidebar title", s.sidebarText, renderedSidebar)
        check("sidebar muted text", s.sidebarMuted, renderedSidebar)
        check("sidebar icon", s.text, renderedSidebar, 3)
      }
      check("sidebar hover title", s.sidebarText, s.hover)
      check("sidebar hover muted text", s.sidebarMuted, s.hover)
      check("active tab close icon", s.muted, s.panel, 3)
      check("selected sidebar title", s.sidebarText, s.sidebarSelected)
      check("selected sidebar muted text", s.sidebarMuted, s.sidebarSelected)
      check("message text", s.text, s.message)
      check("button text on accent", s.onAccent, s.accent)
      for (role, color) in s.code { check("code \(role)", color, s.codeBackground) }
      let terminal = s.terminalTheme
      for (index, rgb) in ([terminal.foreground] + (terminal.ansi ?? [])).enumerated() {
        let text = NSColor(rgb: Int(rgb))
        check("terminal color \(index)", text, NSColor(rgb: Int(terminal.background)))
        check("selected terminal color \(index)", text, NSColor(rgb: Int(terminal.selection)))
      }
      check("terminal cursor", NSColor(rgb: Int(terminal.cursor)),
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
      let legacy = DesktopHandoff(settings: nil, storage: [
        "t3code:theme": "t3-chat-dark", "t3code:theme-follow-system": "true",
      ]).preferences(Preferences())
      #expect(legacy.look.id == "t3-chat")
      #expect(legacy.mode == .system)
      let classic = DesktopHandoff(settings: nil, storage: [
        "t3code:theme": "dark", "t3code:theme-follow-system": "false",
      ]).preferences(Preferences())
      #expect(classic.look.id == "fox-t3-code")
      #expect(classic.mode == .dark)
    #endif
    for look in Look.allCases {
      let data = try JSONEncoder().encode(look)
      #expect(try decoder.decode(Look.self, from: data) == look)
      for mode in Mode.allCases {
        #if !FOX_STORE
          let handoff = DesktopHandoff(settings: nil, storage: [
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

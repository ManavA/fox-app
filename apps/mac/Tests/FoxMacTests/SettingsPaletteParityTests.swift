import AppKit
import Foundation
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct SettingsPaletteParityTests {
  @Test func settingsSidebarUsesShippedOrder() {
    #expect(Settings.mainPages.map(\.rawValue) == [
      "General", "Providers", "Appearance", "Chat", "Keyboard shortcuts", "Voice",
      "Agent defaults", "Tools", "Learning", "Local models", "Decision engine", "Computer control",
      "Projects", "Git and issues", "Connections",
      "Archived chats", "About Fox",
    ])
    #expect(Settings.advancedPages.filter { $0.route != "snap-shot" }.map(\.rawValue) == [
      "Browser & devices", "Scheduled tasks", "Folder copies", "Secrets", "Maintenance", "Labs",
    ])
  }

  @Test func paletteSearchMatchesAllWordsAndKeepsOrder() {
    let preferences = Preferences()
    let palette = Palette(
      Style(preferences, offscreen: true),
      [
        Command("Actions", "Find in chat") {},
        Command("Actions", "Open settings") {},
        Command("Actions", "Open chat settings") {},
      ],
      "Search")
    palette.field.stringValue = "chat settings open"
    palette.filter()
    #expect(palette.choices.map(\.title) == ["Open chat settings"])
  }

  @Test func emptyQueryLeavesTheFullPaletteListVisible() {
    let palette = Palette(Style(Preferences(), offscreen: true), [
      Command("Actions", "Open settings"),
      Command("Recent chats", "Example"),
    ], "Search commands")
    palette.centered = true
    let surface = Surface(frame: NSRect(x: 0, y: 0, width: 1100, height: 700))
    surface.addSubview(palette)
    palette.place(in: surface, width: 576, leading: 0)
    palette.layoutSubtreeIfNeeded()
    #expect(palette.frame.height < 220)
    #expect(palette.scroll.frame.height >= palette.table.rect(ofRow: 1).maxY)
    let many = Palette(Style(Preferences(), offscreen: true), (0..<80).map { Command("Actions", "Action \($0)") }, "Search commands")
    many.centered = true
    surface.addSubview(many)
    many.place(in: surface, width: 576, leading: 0)
    #expect(many.frame.height <= Overlay.listTop + Overlay.list + Overlay.footer && many.frame.minY == palette.frame.minY)
    #expect(palette.frame.minY == 60 && palette.frame.width == 480 && palette.frame.midX == 550)
    #expect(palette.table.numberOfRows == 2)
    #expect(palette.empty.isHidden)
    #expect(palette.table.tableColumns.first?.width == palette.scroll.contentSize.width)
  }

  @Test func themeSlotsAndImportedColorsRoundTrip() throws {
    let bytes = Data("""
      {"version":1,"name":"Local theme","appearance":"light",
       "colors":{"accent":"oklch(0 0 0)","canvas":"#ff00ff"},
       "variants":{"dark":{"accent":"#ffaa55"}}}
      """.utf8)
    let custom = try CustomTheme.importFoxFile(bytes)
    #expect(custom.light?.accent == 0)
    #expect(custom.light?.canvas == 0xff00ff)
    #expect(custom.dark?.accent == 0xffaa55)
    var preferences = Preferences()
    preferences.customThemes = [custom]
    preferences.chooseTheme(custom.look, for: .light)
    preferences.chooseTheme(.terminal, for: .dark)
    let data = try JSONEncoder().encode(preferences)
    let saved = try JSONDecoder().decode(Preferences.self, from: data)
    #expect(saved.theme(for: .light).id == custom.id)
    #expect(saved.theme(for: .dark) == .terminal)
    #expect(!Style(saved, offscreen: true, systemDark: false).dark)
    #expect(Style(saved, offscreen: true, systemDark: true).dark)
  }
}

#if !FOX_STORE
  extension SettingsPaletteParityTests {
    @Test func nativeRowsSearchByShippedNameAndAlias() {
      #expect(Settings.searchResults("appearance ansi").first?.title == "Terminal colors")
      #expect(Settings.searchResults("keep awake").first?.page == .maintenance)
      #expect(!Settings.searchResults("wsl only").contains { $0.page == .computers })
    }

    @Test func settingsAndDiffToolbarShareLayout() throws {
      let fixture = FixtureServer()
      let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
      let settings = Settings(workspace)
      settings.select(.chat)
      func picker(in view: NSView) -> Choice? {
        if let control = view as? Choice, control.accessibilityLabel() == "Show changes" {
          return control
        }
        return view.subviews.lazy.compactMap { picker(in: $0) }.first
      }
      let choice = try #require(picker(in: settings))
      #expect(choice.titleOfSelectedItem == "Stacked")
      choice.selectItem(withTitle: "Split")
      choice.change()
      #expect(workspace.p.diffLayout == .split)
      let inspector = Inspector("Changes", "sample", fixture, workspace)
      workspace.inspector = inspector
      #expect(inspector.sideBySide)
      inspector.setSideBySide(false)
      #expect(workspace.p.diffLayout == .stacked)
      settings.restoreDeviceDefaults()
      #expect(workspace.p.diffLayout == nil)
      #expect(!inspector.sideBySide)
    }

    @Test func restoreEveryDeviceSetting() throws {
      let fixtures: [String: Any] = [
        "look": "fox-paper", "appLook": "monospace", "mode": "Dark", "language": "fr", "wide": false,
        "chatWidth": "full", "density": "compact", "paneHeadersOnHover": true, "accentColor": "violet", "interfaceFont": "Helvetica",
        "sendReturn": false, "sendShortcut": "mod-enter-multiline", "followUpBehavior": "queue",
        "chatDetail": "everything", "openChatAtLastMessage": true, "resizeImageAttachments": false,
        "showTabs": false, "screenReaderAnnouncements": "everything", "screenReaderWindowTitle": true,
        "sideThreadOpenTarget": "main", "fileLinkOpenTarget": "panel", "pinnedWorkspacePane": "changes",
        "diffFilesCollapsed": false, "proactivePanelsEnabled": true, "pullRequestLinksOpenInApp": false,
        "diffColors": "blue-orange",
        "diffIgnoreWhitespace": false,
        "toolCallVisibility": "hideSuccessful",
        "richTextComposer": false, "showSkillsInSlashMenu": false,
        "alerts": true, "alertKinds": ["requests": false],
        "alertSound": "Glass", "terminalColors": "Dark", "needsYouAlert": "off",
        "doneAlert": "off", "failedAlert": "off", "confirmThreadDelete": false,
        "broadcastMode": true,
        "optionMeta": true, "diffLayout": "split",
        "confirmThreadUnpin": true, "confirmThreadArchive": true, "sidebarProjectSortOrder": "manual",
        "confirmQuit": "direct", "hiddenNavigationEntries": ["usage"],
        "sidebarProjectGroupingMode": "separate", "usageLimitsShowUsed": true,
        "hostRequestNotificationsEnabled": false,
        "timestampFormat": "24-hour",
        "sidebarWorkingShelfEnabled": false, "sidebarView": ["organize": "project"],
        "lightTheme": "fox-paper", "darkTheme": "fox-green-phosphor",
        "browserDefaultZoomFactor": 1.25, "browserDefaultAppearance": "dark", "browserLinkTarget": "app",
        "browserSearchEngine": "custom", "browserCustomSearchUrl": "https://example.test/?q=%s",
      ]
      let data = try JSONEncoder().encode(Preferences())
      #expect(Set(Settings.deviceSettings.map(\.key)) == Set(fixtures.keys))
      for setting in Settings.deviceSettings {
        var values = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        values["origin"] = "https://example.test"
        values[setting.key] = fixtures[setting.key]
        var preferences = try JSONDecoder().decode(
          Preferences.self, from: JSONSerialization.data(withJSONObject: values))
        #expect(setting.changed(preferences))
        setting.restore(&preferences)
        #expect(!setting.changed(preferences))
        #expect(preferences.origin == "https://example.test")
      }
    }
  }
#endif

extension SettingsPaletteParityTests {
  @Test func nestedPaletteDispatchAndBack() throws {
    var didRun = false
    var didDismiss = false
    let palette = Palette(Style(Preferences(), offscreen: true), [
      Command("Actions", "New chat"),
      Command("Actions", "New chat in...", next: {
        Palette.Level(prompt: "Search projects…", commands: [
          Command("Projects", "Example") { didRun = true },
        ])
      }),
      Command("Actions", "Open settings"),
    ], "Search commands")
    palette.dismiss = { didDismiss = true }
    palette.field.stringValue = "chat"
    palette.filter()
    let selected = try #require(palette.choices.firstIndex { $0.title == "New chat in..." })
    #expect(selected > 0)
    palette.select(selected)
    let back = try #require(allViews(palette).compactMap { $0 as? ActionButton }
      .first { $0.accessibilityLabel() == "Back" })
    for goBack in [{ back.performClick(nil) }, { palette.escape() }] {
      palette.performSelection()
      #expect(palette.field.placeholderString == "Search projects…")
      #expect(palette.field.stringValue.isEmpty)
      #expect(!didDismiss)
      goBack()
      #expect(palette.field.stringValue == "chat")
      #expect(palette.table.selectedRow == selected)
      #expect(palette.choices.map(\.title) == ["New chat", "New chat in..."])
    }
    palette.performSelection()
    palette.performSelection()
    #expect(didRun)
    #expect(didDismiss)
  }
}

extension SettingsPaletteParityTests {
  @Test func alertSettingsUseContractKeysAndDefaults() throws {
    let cases: [(AttentionKind, String, AlertMode)] = [
      (.request, "needsYouAlert", .sound),
      (.finished, "doneAlert", .quiet),
      (.failed, "failedAlert", .quiet),
    ]
    for (kind, key, defaultMode) in cases {
      var preferences = Preferences()
      #expect(preferences.alertMode(kind) == defaultMode)
      preferences.setAlertMode(.off, for: kind)
      let data = try JSONEncoder().encode(preferences)
      let encoded = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
      #expect(encoded[key] as? String == "off")
      let saved = try JSONDecoder().decode(Preferences.self, from: data)
      #expect(saved.alertMode(kind) == .off)
      for (other, _, expected) in cases where other != kind {
        #expect(saved.alertMode(other) == expected)
      }
    }
    var migrated = Preferences()
    migrated.alerts = true
    migrated.alertSound = "Silent"
    migrated.alertKinds = ["failed": false]
    #expect(migrated.alertMode(.request) == .quiet)
    #expect(migrated.alertMode(.failed) == .off)
    migrated.migrateBackgroundAlerts()
    #expect(migrated.alerts == nil)
    #expect(migrated.alertKinds == nil)
    #expect(migrated.alertMode(.request) == .quiet)
    #expect(migrated.alertMode(.failed) == .off)
  }
}

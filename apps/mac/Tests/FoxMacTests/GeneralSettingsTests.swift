import AppKit
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct GeneralSettingsTests {
  private func controls(_ view: NSView) -> [NSControl] {
    (view as? NSControl).map { [$0] } ?? view.subviews.flatMap(controls)
  }

  @Test func generalDeviceControlsSaveAndRestore() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.general)
    for (label, key, on) in [
      ("Fox Connect join requests", "hostRequestNotificationsEnabled", false),
      ("Project grouping", "sidebarProjectGroupingMode", false),
      ("Show usage consumed", "usageLimitsShowUsed", true),
      ("Confirm chat unpinning", "confirmThreadUnpin", true),
      ("Confirm chat archiving", "confirmThreadArchive", true),
      ("Confirm chat deletion", "confirmThreadDelete", false),
      ("Working section", "sidebarWorkingShelfEnabled", false),
    ] {
      let toggle = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
        .first { $0.accessibilityLabel() == label })
      toggle.state = on ? .on : .off
      toggle.change?()
      let data = try JSONEncoder().encode(workspace.p)
      let saved = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
      if key == "sidebarProjectGroupingMode" {
        #expect(saved[key] as? String == "separate")
      } else {
        #expect(saved[key] as? Bool == on)
      }
    }
    settings.restoreDeviceDefaults()
    #expect(settings.changedDeviceSettings.isEmpty)
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Open this page in Web Settings" })
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Reopen tabs and panes" })
  }

  @Test func generalNavigationChoicesPersistIndependently() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.general)
    var expected = Set<String>()
    for (key, title) in [("pullRequests", "Pull requests"), ("issues", "Issues"), ("usage", "Usage")] {
      let choice = try #require(controls(settings).compactMap { $0 as? Choice }
        .first { $0.accessibilityLabel() == "Navigation entries" })
      choice.choose?(title)
      expected.insert(key)
      let data = try JSONEncoder().encode(workspace.p)
      let saved = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
      #expect(Set(saved["hiddenNavigationEntries"] as? [String] ?? []) == expected)
    }
  }
}

extension GeneralSettingsTests {
  @Test func generalChoicesUseShippedValues() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.general)
    for (label, key, options) in [
      ("Needs you", "needsYouAlert", [("Off", "off"), ("Quiet", "quiet"), ("Sound", "sound")]),
      ("Done", "doneAlert", [("Off", "off"), ("Quiet", "quiet"), ("Sound", "sound")]),
      ("Failed", "failedAlert", [("Off", "off"), ("Quiet", "quiet"), ("Sound", "sound")]),
      ("Project order", "sidebarProjectSortOrder", [("Last user message", "updated_at"),
        ("Created at", "created_at"), ("Manual", "manual")]),
      ("Quit shortcut", "quitShortcut", [("Direct", "direct"), ("Hold", "hold"), ("Double press", "double-click")]),
      ("Language", "language", [("System default", "system"), ("English", "en")]),
      ("Time format", "timestampFormat", [("System default", "locale"), ("12-hour", "12-hour"), ("24-hour", "24-hour")]),
    ] {
      for (name, raw) in options {
        let choice = try #require(controls(settings).compactMap { $0 as? Choice }
          .first { $0.accessibilityLabel() == label })
        choice.selectItem(withTitle: name)
        choice.change()
        let data = try JSONEncoder().encode(workspace.p)
        let saved = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(saved[key] as? String == raw)
      }
    }
    let panel = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Alert panel" })
    panel.state = .off
    panel.change?()
    #expect(workspace.p.attentionPanelEnabled == false)
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Alert panel shortcut" })
  }

  @Test func usageDirectionAndRepositoryGroupingAffectWorkspace() throws {
    var preferences = Preferences()
    preferences.sidebarProjectGroupingMode = .repositoryPath
    preferences.setProjectGrouping(false)
    preferences.setProjectGrouping(true)
    #expect(preferences.sidebarProjectGroupingMode == .repositoryPath)

    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let projects = try JSONDecoder().decode([Project].self, from: Data(
      """
      [{"id":"trail-main","name":"trail-map","path":"/sample/trail-map","repositoryKey":"remote:trail-map"},
      {"id":"trail-alt","name":"trail-map","path":"/sample/trail-map-alt","repositoryKey":"remote:trail-map"},
      {"id":"notes","name":"field-notes","path":"/sample/field-notes","repositoryKey":"remote:field-notes"}]
      """.utf8))
    workspace.update(ShellState(projects: projects))
    #expect(workspace.projectPickerGroups.map(\.count) == [1, 1, 1])
    preferences.sidebarProjectGroupingMode = .repository
    preferences.usageLimitsShowUsed = true
    workspace.apply(preferences)
    #expect(workspace.projectPickerGroups.map(\.count) == [2, 1])
    #expect(workspace.p.usagePercent(23) == 23)
    #expect(Preferences().usagePercent(23) == 77)
  }

  @Test func hostControlsRespectLocksAndDisconnection() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    workspace.connected = true
    workspace.permissions = ["settings:write", "orchestration:operate"]
    settings.generalHost.loaded = true
    settings.generalHost.config = try JSONDecoder().decode(GeneralHostConfiguration.self, from: Data(
      #"{"telemetry":{"effectiveTier":"off","configuredTier":"full","lockedBy":"managed_policy"},"superAgent":{"on":false,"availability":"managed"}}"#.utf8))
    settings.select(.general)
    let telemetry = try #require(controls(settings).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Telemetry level" })
    #expect(telemetry.titleOfSelectedItem == "Off")
    #expect(!telemetry.isEnabled)
    let mode = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Super agent mode" })
    #expect(!mode.isEnabled)
    workspace.connected = false
    settings.render()
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Super agent mode" })
    #expect(controls(settings).first { $0.accessibilityLabel() == "Set up Phone" }?.isEnabled == false)
  }
}

#if !FOX_STORE
extension GeneralSettingsTests {
  @Test func desktopGeneralSettingsKeepShippedKeys() {
    let handoff = DesktopHandoff(settings: nil, storage: [
      "t3code.hiddenNavigationEntries": #"["usage","issues"]"#,
      "t3code:client-settings:v1": """
        {"sidebarProjectGroupingMode":"repository_path","sidebarWorkingShelfEnabled":false,
        "hostRequestNotificationsEnabled":false,"usageLimitsShowUsed":true,
        "confirmQuit":"double-click","language":"fr","telemetryTier":"minimal",
        "telemetryTierUpdatedAt":"2026-12-30T01:00:00Z"}
        """,
    ])
    let preferences = handoff.preferences(Preferences())
    #expect(preferences.hiddenNavigationEntries == [.usage, .issues])
    #expect(preferences.sidebarProjectGroupingMode == .repositoryPath)
    #expect(preferences.sidebarWorkingShelfEnabled == false)
    #expect(preferences.hostRequestNotificationsEnabled == false)
    #expect(preferences.usageLimitsShowUsed == true)
    #expect(preferences.quitShortcut == .doublePress)
    #expect(preferences.language == "fr")
    #expect(preferences.telemetryTier == .minimal)
  }
}
#endif

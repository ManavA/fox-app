import AppKit
@testable import FoxKit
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
    #expect(workspace.projectPickerGroups.map(\.count).sorted() == [1, 2])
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

extension GeneralSettingsTests {
  @Test func generalProjectOrderIgnoresOldDragOrderAndUsesProjectUpdates() throws {
    let projects = try JSONDecoder().decode([Project].self, from: Data(
      """
      [{"id":"notes","name":"field-notes","path":"/sample/field-notes","createdAt":20,"updatedAt":25},
       {"id":"trail","name":"trail-map","path":"/sample/trail-map","createdAt":10,"updatedAt":30}]
      """.utf8))
    var tabs = Tabs()
    tabs.projectOrder = ["notes", "trail"]
    let workspace = Workspace(FixtureServer(), Preferences(), tabs, live: false)
    workspace.update(ShellState(projects: projects))
    #expect(workspace.orderedSettingsProjects.map(\.id) == ["trail", "notes"])
    var preferences = workspace.p
    preferences.sidebarProjectSortOrder = .manual
    workspace.apply(preferences)
    #expect(workspace.orderedSettingsProjects.map(\.id) == ["notes", "trail"])
  }

  @Test func generalRestoreUsesEffectiveDefaultsAndKeepsAlertPanel() {
    var preferences = Preferences()
    preferences.optionMeta = false
    preferences.confirmThreadArchive = false
    preferences.attentionPanelEnabled = false
    preferences.sidebarProjectSortOrder = .updated
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let settings = Settings(workspace)
    #expect(settings.changedDeviceSettings.isEmpty)
    preferences.optionMeta = true
    workspace.apply(preferences)
    #expect(settings.changedDeviceSettings.map(\.key) == ["optionMeta"])
    settings.restoreDeviceDefaults()
    #expect(workspace.p.optionMeta != true)
    #expect(workspace.p.attentionPanelEnabled == false)
  }
}

extension GeneralSettingsTests {
  @Test func quitShortcutRequiresReleaseAndAcceptsTwoPressesInHoldMode() {
    var gesture = QuitGesture()
    #expect(gesture.press(.hold, at: 10) == .prompt)
    let releasedAt10_2 = gesture.release(at: 10.2)
    #expect(!releasedAt10_2)
    #expect(gesture.press(.hold, at: 10.3) == .quit)
    #expect(gesture.press(.hold, at: 20) == .prompt)
    #expect(gesture.press(.hold, at: 21.3) == .ignore)
    let releasedAt21_3 = gesture.release(at: 21.3)
    #expect(releasedAt21_3)
    #expect(gesture.press(.doublePress, at: 30) == .prompt)
    let releasedAt31_5 = gesture.release(at: 31.5)
    #expect(!releasedAt31_5)
    #expect(gesture.press(.doublePress, at: 32) == .prompt)
    let releasedAt32_1 = gesture.release(at: 32.1)
    #expect(!releasedAt32_1)
    #expect(gesture.press(.doublePress, at: 32.3) == .quit)
    #expect(gesture.press(.direct, at: 40) == .quit)
  }
}

extension GeneralSettingsTests {
  @Test func telemetryWritesReduceAndRequireConsentToRaise() throws {
    let decode = JSONDecoder()
    func host(_ id: String, _ level: String, writable: Bool = true, paused: Bool = false) throws -> GeneralTelemetryHost {
      let configuration = try decode.decode(GeneralHostConfiguration.Telemetry.self, from: Data(
        """
        {"effectiveTier":"\(paused ? "off" : level)","configuredTier":"\(level)","paused":\(paused)}
        """.utf8))
      return GeneralTelemetryHost(id: id, name: id, status: configuration, writable: writable)
    }
    let hosts = try [
      host("trail-map", "full"),
      host("field-notes", "off"),
      host("remote-read-only", "full", writable: false),
      host("paused", "off", paused: true),
    ]
    #expect(hosts.filter { $0.shouldWrite(.minimal, approvedRaises: []) }.map(\.id) == ["trail-map"])
    #expect(hosts.filter { $0.shouldWrite(.minimal, approvedRaises: ["field-notes", "paused"]) }.map(\.id)
      == ["trail-map", "field-notes", "paused"])
  }

  @Test func confirmedPhoneClearsPendingTestWithoutChangingOtherPhones() throws {
    func status(_ confirmedAt: String?) throws -> GeneralPhoneStatus {
      try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(
        """
        {"phones":[{"id":"one","confirmedAt":\(confirmedAt ?? "null"),"current":false},
          {"id":"two","current":false}],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":null}}
        """.utf8))
    }
    var state = GeneralHostState()
    state.acceptPhones(try status(nil))
    state.phoneTests = ["one": "Sent. Look at the phone.", "two": "Not tested yet"]
    state.acceptPhones(try status("\"2026-12-30T06:00:00Z\""))
    #expect(state.phoneTests == ["two": "Not tested yet"])
    #expect(state.phones?.phones.first?.confirmedAt == "2026-12-30T06:00:00Z")
  }
}

extension GeneralSettingsTests {
  @Test func projectGroupingCombinesOnlyMatchingRepositoriesAcrossEnvironments() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let decode = JSONDecoder()
    let local = try decode.decode([Project].self, from: Data(
      #"[{"id":"trail","name":"trail-map","path":"/sample/trail-map","repositoryKey":"remote:trail-map"}]"#.utf8))
    let paired = try decode.decode([Project].self, from: Data(
      #"[{"id":"trail","name":"trail-map","path":"/sample/second/trail-map","repositoryKey":"remote:trail-map"},{"id":"notes","name":"field-notes","path":"/sample/field-notes","repositoryKey":"remote:field-notes"}]"#.utf8))
    workspace.update(ShellState(projects: local))
    let peer = Destination(base: URL(string: "https://field-notes.example")!, environmentID: "field-notes", local: false)
    workspace.pairedProjectShells[peer.environmentID] = (peer, ShellState(projects: paired))
    let group = try #require(workspace.projectPickerGroups.first { $0.count == 2 })
    #expect(group.first?.destination == nil)
    #expect(group.last?.destination == peer)
    var preferences = workspace.p
    preferences.setProjectGrouping(false)
    workspace.apply(preferences)
    #expect(workspace.projectPickerGroups.count == 3)
  }
}

extension GeneralSettingsTests {
  @Test func usageSwitchChangesRenderedIndividualAndPooledBars() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let sources = try JSONDecoder().decode([NativeUsageSource].self, from: Data(
      """
      [{"kind":"cliproxy","label":"trail-map","accounts":[
        {"id":"codex-a","driver":"codex","usageLimits":{"windows":[{"id":"weekly","label":"Weekly","usedPercent":20}]}},
        {"id":"codex-b","driver":"codex","usageLimits":{"windows":[{"id":"weekly","label":"Weekly","usedPercent":40}]}}
      ]}]
      """.utf8))
    let pooled = try #require(UsageBarReading.rows(providers: [], sources: sources, model: nil).first)
    let individual = UsageBarReading(label: "Claude · Weekly", used: 23, resetsAt: nil)
    func bars() -> [UsageBar] {
      [pooled, individual].map { UsageBar($0, preferences: workspace.p, style: workspace.s, width: 100) }
    }
    #expect(bars().map(\.reading) == ["70% remaining", "77% remaining"])
    let toggle = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Show usage consumed" })
    toggle.state = .on
    toggle.change?()
    #expect(bars().map(\.reading) == ["30% used", "23% used"])
    #expect(bars().map(\.fillWidth) == [30, 23])
  }

  @Test func workingShelfHoldsMonitoringAndReturnsItToTheTop() throws {
    let sidebar = SourceList(Style(Preferences()))
    let now = Date()
    let monitor = Chat(id: "trail-map", projectID: "trail-map", title: "Check the distance function",
      status: .idle, updatedAt: now.addingTimeInterval(-500), monitoring: true)
    let idle = Chat(id: "field-notes", projectID: "field-notes", title: "Summarize the field notes",
      status: .idle, updatedAt: now.addingTimeInterval(-200))
    sidebar.update(ShellState(chats: [monitor, idle]), nil)
    #expect(sidebar.entries.firstIndex { $0.name == "Working" } != nil)
    var returned = monitor
    returned.status = .needsYou
    sidebar.update(ShellState(chats: [idle, returned]), nil)
    #expect(sidebar.entries.compactMap(\.chat?.id).first == monitor.id)
    var preferences = Preferences()
    preferences.sidebarAgentsByState = true
    preferences.sidebarWorkingShelfEnabled = false
    sidebar.s = Style(preferences)
    sidebar.update(ShellState(chats: [monitor, idle]), nil)
    #expect(sidebar.entries.allSatisfy { $0.name != "Working" })
  }

  @Test func generalTimeFormatChangesTheRenderedMessageTimestamp() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let row = MessageRow()
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    let date = try #require(calendar.date(from: DateComponents(year: 2026, month: 9, day: 2, hour: 18, minute: 45)))
    let message = ChatMessage(id: "trail-map", role: .assistant, text: "The trail is 6.4 km.", createdAt: date)
    func render() -> String? {
      _ = row.bind(message, width: 800, style: workspace.s, open: false, answer: nil, agent: "Codex",
        root: nil, proposal: nil, groupCount: nil, showGroup: false, toggleGroup: {},
        failure: nil, toggle: {}, respond: { _ in })
      return row.subviews.compactMap { $0 as? NSTextField }.first?.stringValue
    }
    let change = try #require(controls(settings).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Time format" })
    change.choose?("12-hour")
    #expect(render()?.contains("6:45") == true)
    change.choose?("24-hour")
    #expect(render() == "18:45")
  }
}

extension GeneralSettingsTests {
  @Test func joinRequestsAreOffWhenDisabledAndMutedForTwentyFourHours() throws {
    let request = try JSONDecoder().decode(ConnectHostRequest.self, from: Data(
      #"{"requestId":"hr_aaaaaaaaaaaaaaaa","status":"pending","environmentPublicKey":"YWJj","hostKeyThumbprint":"ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0","reported":{"hostName":"trail-map","platform":"darwin","arch":"arm64","version":"1.0.0"},"expiresAt":"2099-12-30T00:00:00Z"}"#.utf8))
    var state = ConnectNoticeState()
    let now = Date()
    #expect(state.notice(in: [request], enabled: false, at: now) == nil)
    #expect(state.notice(in: [request], enabled: true, at: now) == request)
    state.mute(at: now)
    #expect(state.notice(in: [request], enabled: true, at: now.addingTimeInterval(86_399)) == nil)
    #expect(state.notice(in: [request], enabled: true, at: now.addingTimeInterval(86_400)) == request)
  }
}

extension GeneralSettingsTests {
  @Test func generalLanguageChoiceChangesTheVisiblePage() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let select = try #require(controls(settings).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Language" })
    let french = try #require(Locale(identifier: "fr").localizedString(forIdentifier: "fr"))
    select.choose?(french)
    #expect(workspace.p.language == "fr")
    let fields = controls(settings).compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(!fields.contains("Working section"))
    #expect(!fields.contains("Privacy & telemetry"))
  }

  @Test func shiftOnlyAlertShortcutKeepsARealKey() throws {
    let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .shift,
      timestamp: 0, windowNumber: 0, context: nil, characters: "A", charactersIgnoringModifiers: "A",
      isARepeat: false, keyCode: 0))
    let shortcut = try #require(AttentionShortcut(event))
    #expect(shortcut.title == "⇧A")
    let saved = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(shortcut)) as? [String: Any])
    #expect(saved["key"] as? String == "a")
    #expect(saved["shiftKey"] as? Bool == true)
    #expect(saved["metaKey"] as? Bool == false)
    #expect(saved["keyCode"] == nil)
  }
}

actor GeneralHostFixture: GeneralHostAPI {
  var phones: GeneralPhoneStatus
  var mode: GeneralHostConfiguration.SuperAgent
  var tested: [String] = []
  var changes: [Bool] = []
  var failSuperAgent = false
  let stream = AsyncThrowingStream<GeneralHostConfiguration, Error>.makeStream()

  init() throws {
    phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(
      #"{"phones":[{"id":"field-notes","label":"Phone","current":false}],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":null}}"#.utf8))
    mode = try JSONDecoder().decode(GeneralHostConfiguration.SuperAgent.self,
      from: Data(#"{"on":true,"availability":"ready"}"#.utf8))
  }

  func generalHostConfiguration() async throws -> GeneralHostConfiguration {
    GeneralHostConfiguration(telemetry: nil, superAgent: mode)
  }

  nonisolated func observeGeneralHostConfiguration() -> AsyncThrowingStream<GeneralHostConfiguration, Error> {
    stream.stream
  }

  func generalComputerPermissionsMissing() async throws -> Bool { false }

  func setMacSuperAgent(_ enabled: Bool) async throws {
    changes.append(enabled)
    if failSuperAgent { throw FoxClientError.rejected("Approval declined") }
    mode = try JSONDecoder().decode(GeneralHostConfiguration.SuperAgent.self,
      from: Data(#"{"on":false,"availability":"ready"}"#.utf8))
    stream.continuation.yield(GeneralHostConfiguration(telemetry: nil, superAgent: mode))
  }

  func declineSuperAgent() { failSuperAgent = true }
  func generalPhoneStatus() async throws -> GeneralPhoneStatus { phones }
  func testGeneralPhone(_ id: String) async throws -> String { tested.append(id); return "sent" }
  func removeGeneralPhone(_ id: String) async throws {}
  func setGeneralPhoneOptions(_ options: GeneralPhoneStatus.Options) async throws {
    phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from:
      JSONEncoder().encode(FixtureStatus(options: options)))
  }
  func phoneAlertsSetup() async throws -> PhoneAlertsSetup {
    try JSONDecoder().decode(PhoneAlertsSetup.self, from: Data(#"{"state":"tailscale-off"}"#.utf8))
  }
  func phonePairingLink(at base: URL) async throws -> (id: String, url: URL) { ("sample", base) }
  func closePhonePairingLink(_ id: String) async throws {}
  func confirm() throws {
    phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(
      #"{"phones":[{"id":"field-notes","current":false,"confirmedAt":"2026-12-30T06:00:00Z"}],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":null}}"#.utf8))
  }

  private struct FixtureStatus: Encodable {
    struct Phone: Encodable {
      var id = "field-notes"
      var label = "Phone"
      var current = false
    }

    var phones = [Phone()]
    let options: GeneralPhoneStatus.Options
  }
}

extension GeneralSettingsTests {
  @Test func phoneSettingsDispatchChangesAndSendATest() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    workspace.permissions = ["settings:write", "orchestration:operate"]
    let api = try GeneralHostFixture()
    let settings = Settings(workspace, generalHostAPI: api)
    let status = try await api.generalPhoneStatus()
    #expect(settings.acceptGeneralPhoneStatus(status, from: api))
    let test = try #require(controls(settings).compactMap { $0 as? ActionButton }
      .first { $0.accessibilityLabel() == "Send a test Phone" })
    test.run?()
    await settings.generalPhoneWrite?.value
    #expect(await api.tested == ["field-notes"])
    #expect(settings.generalHost.phoneTests["field-notes"] == "Sent. Look at the phone.")
    try await api.confirm()
    #expect(settings.acceptGeneralPhoneStatus(try await api.generalPhoneStatus(), from: api))
    #expect(settings.generalHost.phoneTests["field-notes"] == nil)

    let quiet = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Phone: quiet hours" })
    quiet.state = .on
    quiet.change?()
    await settings.generalPhoneWrite?.value
    #expect(try await api.generalPhoneStatus().options.quietHours?.start == "22:00")
    settings.stopGeneralObservers()
  }

  @Test func superAgentFailureStaysInItsRowAndCanRetry() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    workspace.permissions = ["orchestration:operate"]
    let api = try GeneralHostFixture()
    await api.declineSuperAgent()
    let settings = Settings(workspace, generalHostAPI: api)
    settings.generalHost.config = try await api.generalHostConfiguration()
    settings.render()
    let mode = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Super agent mode" })
    mode.state = .off
    mode.change?()
    #expect(!settings.generalHost.superAgentAsking)
    await settings.generalSuperAgentWrite?.value
    #expect(await api.changes == [false])
    #expect(settings.generalHost.superAgentMessage != nil)
    #expect(settings.generalHost.telemetryMessage == nil)
    #expect(settings.generalHost.config?.superAgent?.on == true)
    settings.stopGeneralObservers()
  }
}

extension GeneralSettingsTests {
  @Test func navigationMenuTogglesTheSameCheckboxTwiceAndRestoresSidebarVisibility() throws {
    let app = NSApplication.shared
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 650),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = settings
    settings.layoutSubtreeIfNeeded()
    defer {
      settings.generalNavigationMenu?.close()
      window.close()
    }
    let choice = try #require(controls(settings).compactMap { $0 as? NavigationEntriesChoice }.first)
    #expect(choice.accessibilityPerformPress())
    let popup = try #require(settings.generalNavigationMenu)
    let menu = try #require(popup.contentViewController?.view)
    let usage = try #require(controls(menu).compactMap { $0 as? ActionButton }.first { $0.title == "Usage" })
    #expect(usage.state == .on)
    usage.run?()
    #expect(settings.generalNavigationMenu === popup)
    #expect(usage.state == .off)
    #expect(workspace.p.hiddenNavigationEntries == [.usage])
    workspace.frame.size = NSSize(width: 1440, height: 900)
    workspace.needsLayout = true
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.footerButtons[2].isHidden)
    usage.run?()
    #expect(usage.state == .on)
    workspace.needsLayout = true
    workspace.layoutSubtreeIfNeeded()
    #expect(!workspace.footerButtons[2].isHidden)
    #expect(workspace.p.hiddenNavigationEntries == nil)
    #expect(!app.isActive)
  }
}

extension GeneralSettingsTests {
  @Test func restoreUsesTheConfirmationActions() throws {
    var preferences = Preferences()
    preferences.confirmThreadArchive = true
    preferences.attentionPanelEnabled = false
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let settings = Settings(workspace)
    let cancelDialog = try #require(settings.restoreDefaultsConfirmation())
    let cancelView = try #require(cancelDialog.panel.contentView)
    let cancel = try #require(controls(cancelView).compactMap { $0 as? ActionButton }
      .first { $0.title == "Cancel" })
    cancel.run?()
    #expect(workspace.p.confirmThreadArchive == true)
    let restoreDialog = try #require(settings.restoreDefaultsConfirmation())
    let restoreView = try #require(restoreDialog.panel.contentView)
    let restore = try #require(controls(restoreView).compactMap { $0 as? ActionButton }
      .first { $0.title == "Restore" })
    restore.run?()
    #expect(workspace.p.confirmThreadArchive != true)
    #expect(workspace.p.attentionPanelEnabled == false)
    #expect(settings.restoreDefaultsConfirmation() == nil)
  }
}

extension GeneralSettingsTests {
  @Test func deviceTelemetryReductionSurvivesANamedHostFailure() async throws {
    var preferences = Preferences()
    preferences.telemetryTier = .full
    preferences.telemetryTierUpdatedAt = "2026-12-29T00:00:00Z"
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let settings = Settings(workspace)
    let status = try JSONDecoder().decode(GeneralHostConfiguration.Telemetry.self, from:
      Data(#"{"effectiveTier":"full","configuredTier":"full"}"#.utf8))
    settings.generalPeerHosts["trail-map"] = GeneralTelemetryHost(id: "trail-map", name: "trail-map",
      status: status, writable: true, write: { _, _, _ in throw FoxClientError.disconnected })
    settings.applyTelemetry(.off, approvedRaises: [])
    #expect(workspace.p.telemetryTier == .off)
    await settings.generalTelemetryWrite?.value
    #expect(workspace.p.telemetryTier == .off)
    #expect(settings.generalHost.telemetryMessage == "Could not save telemetry on trail-map.")
  }
}

import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct GeneralSettingsTests {
  private func controls(_ view: NSView) -> [NSControl] {
    (view as? NSControl).map { [$0] } ?? view.subviews.flatMap(controls)
  }

  private func settingsWindow(_ content: NSView) -> NSWindow {
    let window = GeneralSheetWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 650),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = content
    content.layoutSubtreeIfNeeded()
    return window
  }

  @Test func oneListShowsWorkingChatsOnFreshAndResetProfiles() {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let chat = Chat(id: "a", projectID: "p", title: "Draw map", status: .working, updatedAt: .now)
    func working() -> [String] {
      workspace.sidebar.settingsInboxSections([chat]).first { $0.title == "Working" }?.chats.map(\.id) ?? []
    }
    settings.change {
      var list = $0.list
      list.organize = .list
      $0.sidebarView = list
    }
    #expect(working() == ["a"])
    settings.change { $0.sidebarWorkingShelfEnabled = false }
    #expect(working().isEmpty)
    settings.restoreDeviceDefaults()
    settings.change {
      var list = $0.list
      list.organize = .list
      $0.sidebarView = list
    }
    #expect(working() == ["a"])
  }

  @Test func generalDeviceControlsSaveAndRestore() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.general)
    for (label, key, on) in [
      ("When a computer asks to join", "hostRequestNotificationsEnabled", false),
      ("Combine the same project from all computers", "sidebarProjectGroupingMode", false),
      ("Usage bars show what is used", "usageLimitsShowUsed", true),
      ("Confirm chat unpinning", "confirmThreadUnpin", true),
      ("Confirm chat archiving", "confirmThreadArchive", true),
      ("Confirm chat deletion", "confirmThreadDelete", false),
      ("Hide private details", "broadcastMode", true),
      ("Own section for working chats", "sidebarWorkingShelfEnabled", false),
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


}

extension GeneralSettingsTests {
  @Test func theChatThatWaitsLongestIsFirst() {
    func chat(_ id: String, _ status: ChatStatus, _ time: Double, asked: Double? = nil) -> Chat {
      var chat = Chat(id: id, projectID: "p", title: id, status: status, updatedAt: Date(timeIntervalSince1970: time))
      chat.requestAt = asked.map(Date.init(timeIntervalSince1970:))
      return chat
    }
    var preferences = Preferences()
    preferences.sidebarAgentsByState = true
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let chats = [chat("new", .needsYou, 40, asked: 40), chat("old", .needsYou, 50, asked: 10), chat("idle-b", .idle, 30), chat("idle-a", .idle, 20)]
    let sections = workspace.sidebar.settingsInboxSections(chats)
    #expect(sections.first { $0.title == ChatStatus.needsYou.title }?.chats.map(\.id) == ["old", "new"])
    #expect(sections.first { $0.title == ChatStatus.idle.title }?.chats.map(\.id) == ["idle-b", "idle-a"])
  }

  @Test func generalChoicesUseShippedValues() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.general)
    for (label, key, options) in [
      ("When an agent needs you", "needsYouAlert", [("Off", "off"), ("Quiet", "quiet"), ("Sound", "sound")]),
      ("When there is a new result", "doneAlert", [("Off", "off"), ("Quiet", "quiet"), ("Sound", "sound")]),
      ("When an agent fails", "failedAlert", [("Off", "off"), ("Quiet", "quiet"), ("Sound", "sound")]),
      ("Project order", "sidebarProjectSortOrder", [("Last user message", "updated_at"),
        ("Created at", "created_at"), ("Manual", "manual")]),
      ("Quit with ⌘Q", "confirmQuit", [("Direct", "direct"), ("Hold", "hold"), ("Double press", "double-click")]),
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
      .first { $0.accessibilityLabel() == "Alerts in the menu bar" })
    panel.state = .off
    panel.change?()
    #expect(workspace.p.attentionPanelEnabled == false)
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Shortcut for alerts" })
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
      [{"id":"trail-main","name":"trail-map","path":"/sample/trail-map","repositoryKey":"remote:trail-map","repositoryRootPath":"/sample/trail-map"},
      {"id":"trail-alt","name":"trail-map","path":"/sample/trail-map-alt/docs","repositoryKey":"remote:trail-map","repositoryRootPath":"/sample/trail-map-alt"},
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
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Set up Phone" })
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
        "telemetryTierUpdatedAt":"2026-12-30T01:00:00Z","broadcastMode":true}
        """,
    ])
    let preferences = handoff.preferences(Preferences())
    #expect(preferences.hiddenNavigationEntries == [.usage, .issues])
    #expect(preferences.sidebarProjectGroupingMode == .repositoryPath)
    #expect(preferences.sidebarWorkingShelfEnabled == false)
    #expect(preferences.hostRequestNotificationsEnabled == false)
    #expect(preferences.usageLimitsShowUsed == true)
    #expect(preferences.confirmQuit == .doublePress)
    #expect(preferences.language == "fr")
    #expect(preferences.telemetryTier == .minimal)
    #expect(preferences.broadcastMode == true)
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
    workspace.update(ShellState(projects: projects, chats: [
      Chat(id: "trail", projectID: "trail", title: "trail-map", status: .idle,
        updatedAt: Date(timeIntervalSince1970: 60), createdAt: Date(timeIntervalSince1970: 10)),
      Chat(id: "notes", projectID: "notes", title: "field-notes", status: .idle,
        updatedAt: Date(timeIntervalSince1970: 40), createdAt: Date(timeIntervalSince1970: 20)),
    ]))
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
    #expect(gesture.press(.doublePress, at: 33) == .prompt)
    let releasedAt32_1 = gesture.release(at: 33.1)
    #expect(!releasedAt32_1)
    #expect(gesture.press(.doublePress, at: 33.3) == .quit)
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
    let app = Application(server: FixtureServer(), live: false)
    let workspace = app.workspace
    let decode = JSONDecoder()
    let local = try decode.decode([Project].self, from: Data(
      #"[{"id":"trail","name":"trail-map","path":"/sample/trail-map","repositoryKey":"remote:trail-map"}]"#.utf8))
    let paired = try decode.decode([Project].self, from: Data(
      #"[{"id":"trail","name":"trail-map","path":"/sample/second/trail-map","repositoryKey":"remote:trail-map"},{"id":"notes","name":"field-notes","path":"/sample/field-notes","repositoryKey":"remote:field-notes"}]"#.utf8))
    let peer = Destination(base: URL(string: "https://field-notes.example")!, environmentID: "field-notes", local: false)
    let computer = Computer(peer, name: "Field notes")
    computer.facts.connected = true
    computer.receivedShell = true
    computer.shell = ShellState(projects: paired).marked(peer.environmentID)
    app.computers = [computer]
    app.homeShell = ShellState(projects: local)
    app.mergeComputers()
    let group = try #require(workspace.projectPickerGroups.first { $0.count == 2 })
    #expect(group.first?.destination == nil)
    #expect(group.last?.destination == peer)
    var preferences = workspace.p
    preferences.setProjectGrouping(false)
    workspace.apply(preferences)
    #expect(workspace.projectPickerGroups.count == 3)
    preferences.sidebarProjectGroupingMode = .repository
    preferences.sidebarProjectGroupingOverrides = ["field-notes:/sample/second/trail-map": .separate]
    workspace.apply(preferences)
    #expect(workspace.projectPickerGroups.allSatisfy { $0.count == 1 })
    let command = try #require(workspace.commandPaletteActions().first { $0.title == "New chat in..." })
    #expect(command.next?().commands.count == 3)

    preferences.sidebarProjectGroupingMode = .separate
    preferences.lastEnabledProjectGroupingMode = .repositoryPath
    workspace.apply(preferences)
    let settings = Settings(workspace)
    let reset = try #require(controls(settings).compactMap { $0 as? ActionButton }
      .first { $0.accessibilityLabel() == "Combine the same project from all computers: Reset to default" })
    reset.performClick(nil)
    #expect(workspace.p.sidebarProjectGroupingMode == .repository)
    #expect(workspace.p.lastEnabledProjectGroupingMode == .repositoryPath)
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
      .first { $0.accessibilityLabel() == "Usage bars show what is used" })
    toggle.state = .on
    toggle.change?()
    #expect(bars().map(\.reading) == ["30% used", "23% used"])
    #expect(bars().map(\.fillWidth) == [30, 23])
    let reset = try #require(controls(settings).compactMap { $0 as? ActionButton }
      .first { $0.accessibilityLabel() == "Usage bars show what is used: Reset to default" })
    reset.performClick(nil)
    #expect(workspace.p.usageLimitsShowUsed == false)
    #expect(bars().map(\.reading) == ["70% remaining", "77% remaining"])
    #expect(bars().map(\.fillWidth) == [70, 77])
  }

  @Test func workingShelfHoldsMonitoringAndReturnsItToTheTop() throws {
    var shelved = Preferences()
    shelved.sidebarWorkingShelfEnabled = true
    let sidebar = SourceList(Style(shelved))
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
    var working = monitor
    working.status = .working
    sidebar.update(ShellState(chats: [working, idle]), nil)
    #expect(sidebar.entries.contains { $0.name == "Working" })
  }

  @Test func generalTimeFormatChangesTheRenderedMessageTimestamp() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let row = MessageRow()
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    let date = try #require(calendar.date(from: DateComponents(year: 2026, month: 9, day: 2, hour: 18, minute: 45)))
    let message = ChatMessage(id: "trail-map", role: .user, text: "Check the trail distance.", createdAt: date)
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
    let french = "Français"
    select.choose?(french)
    #expect(workspace.p.language == "fr")
    let fields = controls(settings).compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(!fields.contains("Own section for working chats"))
    #expect(!fields.contains("Privacy & telemetry"))
    let labels = controls(settings.selection).compactMap { $0.accessibilityLabel() }
    #expect(labels.contains("Général"))
    #expect(labels.contains("Apparence"))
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
  var removed: [String] = []
  var requestedCode: URL?
  var testResult = "sent"
  var failStatus = false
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
    if failSuperAgent {
      failSuperAgent = false
      throw FoxClientError.rejected("Approval declined")
    }
    mode = try JSONDecoder().decode(GeneralHostConfiguration.SuperAgent.self,
      from: Data("{\"on\":\(enabled),\"availability\":\"ready\"}".utf8))
    stream.continuation.yield(GeneralHostConfiguration(telemetry: nil, superAgent: mode))
  }

  func declineSuperAgent() { failSuperAgent = true }
  func generalPhoneStatus() async throws -> GeneralPhoneStatus {
    if failStatus { throw FoxClientError.disconnected }
    return phones
  }

  func failPhoneStatus() { failStatus = true }
  func failPhoneTest() { testResult = "failed" }
  func testGeneralPhone(_ id: String) async throws -> String { tested.append(id); return testResult }
  func removeGeneralPhone(_ id: String) async throws {
    removed.append(id)
    phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from:
      JSONEncoder().encode(FixtureStatus(phones: [], options: phones.options)))
  }

  func setGeneralPhoneOptions(_ options: GeneralPhoneStatus.Options) async throws {
    phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from:
      JSONEncoder().encode(FixtureStatus(phones: phones.phones.map {
        FixtureStatus.Phone(id: $0.id, label: $0.label, current: $0.current, confirmedAt: $0.confirmedAt)
      }, options: options)))
  }

  func phoneAlertsSetup() async throws -> PhoneAlertsSetup {
    try JSONDecoder().decode(PhoneAlertsSetup.self, from: Data(#"{"state":"ready","url":"https://trail-map.example"}"#.utf8))
  }

  func phonePairingLink(at base: URL) async throws -> (id: String, url: URL) {
    requestedCode = base
    return ("sample", try #require(URL(string: "https://trail-map.example/#token=field-notes")))
  }
  func closePhonePairingLink(_ id: String) async throws {}
  func confirm() throws {
    phones = try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(
      #"{"phones":[{"id":"field-notes","current":false,"confirmedAt":"2026-12-30T06:00:00Z"}],"options":{"chats":"all","onlyWhenNeeded":false,"showContents":false,"quietHours":null}}"#.utf8))
  }

  private struct FixtureStatus: Encodable {
    struct Phone: Encodable {
      var id = "field-notes"
      var label: String? = "Phone"
      var current = false
      var confirmedAt: String?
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

    let chats = try #require(controls(settings).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Chats that alert the phone" })
    chats.selectItem(withTitle: "Pinned chats")
    chats.change()
    await settings.generalPhoneWrite?.value
    #expect(try await api.generalPhoneStatus().options.chats == "pinned")
    for label in ["Phone: only when a chat needs you", "Phone: show what the agent wrote"] {
      let option = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
        .first { $0.accessibilityLabel() == label })
      option.state = .on
      #expect(option.sendAction(option.action, to: option.target))
      await settings.generalPhoneWrite?.value
    }
    let saved = try await api.generalPhoneStatus().options
    #expect(saved.onlyWhenNeeded && saved.showContents)
    let quiet = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Phone: quiet hours" })
    quiet.state = .on
    quiet.change?()
    await settings.generalPhoneWrite?.value
    #expect(try await api.generalPhoneStatus().options.quietHours?.start == "22:00")
    for (label, minute) in [("Quiet from", 19 * 60 + 15), ("Quiet until", 8 * 60 + 5)] {
      let picker = try #require(controls(settings).compactMap { $0 as? NSDatePicker }
        .first { $0.accessibilityLabel() == label })
      #expect(picker.datePickerElements == .hourMinute)
      picker.dateValue = Date(timeIntervalSince1970: TimeInterval(minute * 60))
      #expect(picker.sendAction(picker.action, to: picker.target))
      await settings.generalPhoneWrite?.value
    }
    let hours = try await api.generalPhoneStatus().options.quietHours
    #expect(hours?.start == "19:15")
    #expect(hours?.end == "08:05")
    #expect(hours?.timeZone == TimeZone.current.identifier)
    let clear = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Phone: quiet hours" })
    clear.state = .off
    #expect(clear.sendAction(clear.action, to: clear.target))
    await settings.generalPhoneWrite?.value
    #expect(try await api.generalPhoneStatus().options.quietHours == nil)
    let confirmed = try #require(settings.generalHost.phones?.phones.first)
    #expect(settings.generalPhoneTestColor(confirmed) == workspace.s.green)
    await api.failPhoneTest()
    let retry = try #require(controls(settings).compactMap { $0 as? ActionButton }
      .first { $0.accessibilityLabel() == "Send a test Phone" })
    retry.performClick(nil)
    await settings.generalPhoneWrite?.value
    #expect(settings.generalPhoneTestColor(confirmed) == workspace.s.red)
    await api.failPhoneStatus()
    #expect(settings.acceptGeneralPhoneStatus(try? await api.generalPhoneStatus(), from: api))
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Phone: quiet hours" })
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Set up Phone" })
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
    let retry = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Super agent mode" })
    #expect(retry.state == .on)
    retry.state = .off
    #expect(retry.sendAction(retry.action, to: retry.target))
    await settings.generalSuperAgentWrite?.value
    #expect(await api.changes == [false, false])
    #expect(settings.generalHost.superAgentMessage == nil)
    #expect(settings.generalHost.config?.superAgent?.on == false)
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
    workspace.frame.size = NSSize(width: 1440, height: 900)
    for (entry, index) in [(NavigationEntry.pullRequests, 0), (.issues, 1), (.usage, 2)] {
      let option = try #require(controls(menu).compactMap { $0 as? ActionButton }.first { $0.title == entry.title })
      #expect(option.state == .on)
      option.performClick(nil)
      #expect(settings.generalNavigationMenu === popup)
      #expect(option.state == .off)
      #expect(workspace.p.hiddenNavigationEntries == [entry])
      workspace.needsLayout = true
      workspace.layoutSubtreeIfNeeded()
      #expect(workspace.footerButtons[index].isHidden)
      option.performClick(nil)
      #expect(option.state == .on)
      workspace.needsLayout = true
      workspace.layoutSubtreeIfNeeded()
      #expect(!workspace.footerButtons[index].isHidden)
      #expect(workspace.p.hiddenNavigationEntries == [])
    }
    #expect(!app.isActive)
  }
}

extension GeneralSettingsTests {
  @Test func restoreUsesTheConfirmationActions() throws {
    var preferences = Preferences()
    preferences.confirmThreadArchive = true
    preferences.attentionPanelEnabled = false
    preferences.hiddenNavigationEntries = [.usage]
    preferences.timestampFormat = .twentyFourHour
    preferences.mode = .dark
    preferences.sidebarAgentsByState = true
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let settings = Settings(workspace)
    let window = settingsWindow(settings)
    defer { window.close() }
    func show() throws -> NSView {
      let restore = try #require(controls(settings).compactMap { $0 as? ActionButton }
        .first { $0.title == "Restore device defaults" })
      restore.performClick(nil)
      return try #require(window.attachedSheet?.contentView)
    }
    let firstSheet = try show()
    #expect(controls(firstSheet).compactMap { $0 as? NSTextField }.contains {
      $0.stringValue == "This will reset: Links in the side list, Light or dark, Time format, Ask before archiving."
    })
    let cancel = try #require(controls(firstSheet).compactMap { $0 as? ActionButton }
      .first { $0.title == "Cancel" })
    cancel.performClick(nil)
    #expect(workspace.p.confirmThreadArchive == true)
    let restore = try #require(controls(try show()).compactMap { $0 as? ActionButton }
      .first { $0.title == "Confirm" })
    restore.performClick(nil)
    #expect(workspace.p.confirmThreadArchive != true)
    #expect(workspace.p.attentionPanelEnabled == false)
    #expect(workspace.p.sidebarAgentsByState == true)
    #expect(workspace.p.hiddenNavigationEntries == nil)
    #expect(workspace.p.timestampFormat == nil)
    #expect(workspace.p.mode == .system)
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
    #expect(settings.generalHost.telemetryMessage == "Not changed: trail-map.")
  }
}

extension GeneralSettingsTests {
  @Test func setupShowsCodeAndRemovesPhone() async throws {
    let api = try GeneralHostFixture()
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.permissions = ["access:write", "orchestration:operate"]
    let settings = Settings(workspace, generalHostAPI: api)
    #expect(!controls(settings).contains { $0.accessibilityLabel() == "Set up Phone" })
    #expect(settings.acceptGeneralPhoneStatus(try await api.generalPhoneStatus(), from: api))
    let window = settingsWindow(settings)
    defer {
      settings.generalPhoneDialog?.dialog.close()
      settings.stopGeneralObservers()
      window.close()
    }
    let setup = GeneralPhoneDialog(settings: settings, server: api, address: try await api.phoneAlertsSetup())
    settings.generalPhoneDialog = setup
    setup.present(on: window)
    let sheet = try #require(window.attachedSheet?.contentView)
    func button(_ title: String) throws -> ActionButton {
      try #require(controls(sheet).compactMap { $0 as? ActionButton }.first { $0.title == title })
    }
    try button("Android").performClick(nil)
    try button("Show the code").performClick(nil)
    await setup.codeRequest?.value
    #expect(await api.requestedCode?.host == "trail-map.example")
    #expect(try button("New code").isEnabled)
    func pairingImage(in view: NSView) -> NSImage? {
      if let image = view as? NSImageView, image.accessibilityLabel() == "Address of Fox for the phone" {
        return image.image
      }
      return view.subviews.lazy.compactMap { pairingImage(in: $0) }.first
    }
    #expect(pairingImage(in: sheet) != nil)
    try button("Remove").performClick(nil)
    await settings.generalPhoneWrite?.value
    #expect(await api.removed == ["field-notes"])
    #expect(settings.generalHost.phones?.phones.isEmpty == true)
    #expect(!controls(sheet).contains { $0.accessibilityLabel() == "Remove Phone" })
  }

  @Test func telemetryCheckboxesPreviewWritesAndRejectStaleRaises() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    let window = settingsWindow(settings)
    defer { window.close() }
    let hostStatus = try telemetryStatus(.minimal)
    let trail = TelemetryRecorder()
    let notes = TelemetryRecorder()
    let hosts = [
      GeneralTelemetryHost(id: "trail-map", name: "trail-map", status: hostStatus, writable: true,
        write: { tier, _, raise in await trail.record(tier, raise: raise); return tier }),
      GeneralTelemetryHost(id: "field-notes", name: "field-notes", status: hostStatus, writable: true,
        write: { tier, _, raise in await notes.record(tier, raise: raise); return tier }),
    ]
    settings.generalPeerHosts = Dictionary(uniqueKeysWithValues: hosts.map { ($0.id, $0) })
    let review = settings.telemetryReview(.full, current: .off, hosts: hosts, raises: hosts)
    review.present(on: window)
    let content = try #require(window.attachedSheet?.contentView)
    let buttons = controls(content).compactMap { $0 as? NSButton }
    let note = try #require(controls(content).compactMap { $0 as? NSTextField }
      .first { $0.stringValue.hasPrefix("Applies to:") })
    let option = try #require(buttons.first { $0.title == "field-notes" })
    option.performClick(nil)
    #expect(note.stringValue == "Applies to: this device, trail-map.")
    option.performClick(nil)
    #expect(note.stringValue == "Applies to: this device, trail-map, field-notes.")
    settings.generalPeerHosts["trail-map"]?.status = try telemetryStatus(.off)
    let confirm = try #require(buttons.first { $0.title == "Use Full" })
    confirm.performClick(nil)
    #expect(window.attachedSheet === review.panel)
    #expect(!option.isEnabled && !confirm.isEnabled)
    #expect(buttons.first { $0.title == "Cancel" }?.isEnabled == false)
    await settings.generalTelemetryWrite?.value
    #expect(window.attachedSheet == nil)
    #expect(await trail.tiers.isEmpty)
    #expect(await notes.tiers == [.full])
    #expect(await notes.raises == [true])
    #expect(settings.generalHost.telemetryMessage == "Not changed: trail-map.")
  }

  @Test func newerTelemetryReductionReachesDeviceAndReturningHost() async throws {
    let fleet = GeneralTelemetryFleet()
    let first = "2026-12-29T00:00:00Z"
    let second = "2026-12-30T00:00:00.123Z"
    let lockedAt = "2026-12-31T00:00:00Z"
    var local = GeneralTelemetryFleet.Choice(tier: .full, timestamp: first)
    fleet.local = { local }
    fleet.save = { local = $0 }
    let recorder = TelemetryRecorder()
    var target = GeneralTelemetryHost(id: "trail-map", name: "trail-map", status: try telemetryStatus(.full),
      writable: true, connected: false, choice: .init(tier: .full, timestamp: first), syncWrite: { tier, stamp in
        await recorder.record(tier, stamp: stamp)
        return try telemetryStatus(tier)
      })
    fleet.update(target)
    fleet.update(GeneralTelemetryHost(id: "lock", name: "Lock",
      status: try telemetryStatus(.off, lock: "managed_policy"), writable: true,
      choice: .init(tier: .off, timestamp: lockedAt)))
    #expect(local.tier == .full)
    fleet.update(GeneralTelemetryHost(id: "field-notes", name: "field-notes", status: try telemetryStatus(.minimal),
      writable: true, choice: .init(tier: .minimal, timestamp: second)))
    #expect(local == .init(tier: .minimal, timestamp: second))
    #expect(await recorder.tiers.isEmpty)
    target.connected = true
    fleet.update(target)
    await fleet.waitForWrites()
    #expect(await recorder.tiers == [.minimal])
    #expect(await recorder.stamps == [second])
    #expect(fleet.hosts["trail-map"]?.status?.configuredTier == .minimal)
  }

  @Test func alertShortcutRecordingCanCancelAndLeavesTabAvailable() throws {
    let control = ShortcutButton(title: "Set shortcut", target: nil, action: nil)
    control.toolTip = control.title
    let view = Surface()
    view.put(control, 20, 20, 130, 30)
    let window = settingsWindow(view)
    defer { window.close() }
    var hint: String?
    var recorded: AttentionShortcut?
    control.recordStatus = { hint = $0 }
    control.recordEvent = { recorded = $0.flatMap(AttentionShortcut.init); return true }
    let click = try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero,
      modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
      eventNumber: 0, clickCount: 1, pressure: 1))
    func key(_ type: NSEvent.EventType, _ keyCode: UInt16, _ value: String, _ flags: NSEvent.ModifierFlags) throws -> NSEvent {
      try #require(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
        timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: value,
        charactersIgnoringModifiers: value, isARepeat: false, keyCode: keyCode))
    }
    #expect(window.makeFirstResponder(control))
    #expect(!control.isRecording)
    control.mouseDown(with: click)
    #expect(control.isRecording)
    let tab = try key(.keyDown, 48, "\t", [])
    #expect(!control.performKeyEquivalent(with: tab))
    control.flagsChanged(with: try key(.flagsChanged, 56, "", [.control, .shift]))
    #expect(hint == "Try a shortcut such as Ctrl+Shift+2.")
    control.mouseDown(with: click)
    #expect(!control.isRecording && hint == nil)
    control.mouseDown(with: click)
    control.keyDown(with: try key(.keyDown, 0, "A", .shift))
    #expect(recorded?.title == "⇧A")
    #expect(!control.isRecording)
  }
}

private func telemetryStatus(_ tier: GeneralTelemetryTier, lock: String? = nil) throws -> GeneralHostConfiguration.Telemetry {
  var status = ["effectiveTier": tier.rawValue, "configuredTier": tier.rawValue]
  status["lockedBy"] = lock
  return try JSONDecoder().decode(GeneralHostConfiguration.Telemetry.self, from: JSONEncoder().encode(status))
}

private actor TelemetryRecorder {
  var tiers: [GeneralTelemetryTier] = []
  var raises: [Bool] = []
  var stamps: [String] = []
  func record(_ tier: GeneralTelemetryTier, raise: Bool = false, stamp: String? = nil) {
    tiers.append(tier)
    raises.append(raise)
    if let stamp { stamps.append(stamp) }
  }
}


@MainActor
private final class GeneralSheetWindow: NSWindow {
  private var presentedSheet: NSWindow?
  private var completion: ((NSApplication.ModalResponse) -> Void)?
  override var attachedSheet: NSWindow? { presentedSheet }

  override func beginSheet(_ sheetWindow: NSWindow,
    completionHandler handler: ((NSApplication.ModalResponse) -> Void)? = nil
  ) {
    presentedSheet = sheetWindow
    completion = handler
  }

  override func endSheet(_ sheetWindow: NSWindow, returnCode: NSApplication.ModalResponse) {
    guard presentedSheet === sheetWindow else { return }
    let complete = completion
    presentedSheet = nil
    completion = nil
    complete?(returnCode)
  }
}

extension GeneralSettingsTests {
  @Test func joinRequestPreferenceHidesTheNoticeAndNoticeActionsMute() async throws {
    let request = try JSONDecoder().decode(ConnectHostRequest.self, from: Data(
      #"{"requestId":"hr_aaaaaaaaaaaaaaaa","status":"pending","environmentPublicKey":"YWJj","hostKeyThumbprint":"ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0","reported":{"hostName":"trail-map","platform":"darwin","arch":"arm64","version":"1.0.0"},"expiresAt":"2099-12-30T00:00:00Z"}"#.utf8))
    let original = Surface()
    let main = settingsWindow(original)
    let app = Application(server: FixtureServer(), live: false, window: main)
    let settings = Settings(app.workspace)
    let service = ConnectRequestFixture()
    let defaults = try #require(UserDefaults(suiteName: "fox-general-join-test-" + UUID().uuidString))
    let muteKey = "connectJoinRequestsMutedUntil"
    defer {
      defaults.removeObject(forKey: muteKey)
      app.connectJoinNotices.stop()
      main.close()
    }
    app.connectJoinNotices.attach(app, defaults: defaults)
    func notice(_ control: String) -> ActionButton? {
      controls(app.workspace).compactMap { $0 as? ActionButton }.first { $0.title == control }
    }
    func toggle(_ value: Bool) throws {
      let setting = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
        .first { $0.accessibilityLabel() == "When a computer asks to join" })
      setting.state = value ? .on : .off
      #expect(setting.sendAction(setting.action, to: setting.target))
    }
    app.connectJoinNotices.receive([request], from: service)
    #expect(notice("Review") != nil)
    try toggle(false)
    #expect(notice("Review") == nil)
    try toggle(true)
    try #require(notice("Dismiss")).performClick(nil)
    let dismissedUntil = try #require(defaults.object(forKey: muteKey) as? Date)
    #expect((86_390...86_400).contains(dismissedUntil.timeIntervalSinceNow))
    app.connectJoinNotices.receive([request], from: service)
    #expect(notice("Review") == nil)

    defaults.removeObject(forKey: muteKey)
    app.connectJoinNotices.attach(app, defaults: defaults)
    try #require(notice("Review")).performClick(nil)
    let review = try #require(main.attachedSheet?.contentView)
    let reject = try #require(controls(review).compactMap { $0 as? ActionButton }.first { $0.title == "Reject" })
    reject.performClick(nil)
    await app.connectJoinNotices.operation?.value
    #expect(await service.decisions == [false])
    let rejectedUntil = try #require(defaults.object(forKey: muteKey) as? Date)
    #expect((86_390...86_400).contains(rejectedUntil.timeIntervalSinceNow))
    #expect(notice("Review") == nil)
  }
}

private actor ConnectRequestFixture: ConnectHostRequestService {
  var decisions: [Bool] = []
  func list() async throws -> [ConnectHostRequest] { [] }
  func decide(_ request: ConnectHostRequest, approve: Bool) async throws { decisions.append(approve) }
}

extension GeneralSettingsTests {
  @Test func quitMonitorHandlesCommandQWithoutTerminatingTestApp() throws {
    let main = settingsWindow(Surface())
    let app = Application(server: FixtureServer(), live: false, window: main)
    let settings = Settings(app.workspace)
    let quitChoice = try #require(controls(settings).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Quit with ⌘Q" })
    quitChoice.selectItem(withTitle: "Hold")
    quitChoice.change()
    let monitor = QuitShortcutMonitor()
    var quits = 0
    monitor.install(for: app) { quits += 1 }
    defer { main.close() }

    for (type, time) in [(NSEvent.EventType.keyDown, 1.0), (.keyUp, 1.1), (.keyDown, 1.2)] {
      let event = try #require(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: .command,
        timestamp: time, windowNumber: main.windowNumber, context: nil, characters: "q",
        charactersIgnoringModifiers: "q", isARepeat: false, keyCode: 12))
      NSApp.sendEvent(event)
    }
    #expect(quits == 1)
  }
}

extension GeneralSettingsTests {
  @Test(.timeLimit(.minutes(1))) func chatConfirmationsCancelAndCommitFromSidebar() async throws {
    let server = FixtureServer()
    try await server.send(.newProject(id: "trail-map", title: "trail-map", path: "/sample/trail-map"))
    try await server.send(.newProject(id: "field-notes", title: "field-notes", path: "/sample/field-notes"))
    try await server.send(.newChat(projectID: "trail-map", id: "trail-map", title: "Check trail distances"))
    try await server.send(.newChat(projectID: "field-notes", id: "field-notes", title: "Summarize field notes"))
    var states = server.shell().makeAsyncIterator()
    let workspace = Workspace(server, Preferences(), Tabs(), live: false)
    let state = try #require(try await states.next())
    workspace.update(state)
    let trail = try #require(state.chats.first { $0.id == "trail-map" })
    let notes = try #require(state.chats.first { $0.id == "field-notes" })
    let settings = Settings(workspace)
    let main = settingsWindow(workspace)
    defer { main.close() }

    func enable(_ label: String) throws {
      let control = try #require(controls(settings).compactMap { $0 as? SettingsSwitch }
        .first { $0.accessibilityLabel() == label })
      control.state = .on
      #expect(control.sendAction(control.action, to: control.target))
    }
    func respond(_ title: String) throws {
      let content = try #require(main.attachedSheet?.contentView)
      let button = try #require(controls(content).compactMap { $0 as? ActionButton }.first { $0.title == title })
      button.performClick(nil)
    }
    let hover = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
      modifierFlags: [], timestamp: 0, windowNumber: main.windowNumber, context: nil,
      eventNumber: 0, trackingNumber: 0, userData: nil))
    func sidebarButton(_ title: String) throws -> ActionButton {
      workspace.layoutSubtreeIfNeeded()
      let sidebar = workspace.sidebar
      let index = try #require(sidebar.entries.firstIndex { $0.chat?.id == trail.id })
      let row = try #require(sidebar.table.view(atColumn: 0, row: index, makeIfNecessary: true))
      row.mouseEntered(with: hover)
      return try #require(controls(row).compactMap { $0 as? ActionButton }.first { $0.title == title })
    }
    try enable("Confirm chat unpinning")
    try sidebarButton("Pin").performClick(nil)
    #expect(workspace.sidebar.pins.contains(trail.id))
    try sidebarButton("Unpin").performClick(nil)
    try respond("Cancel")
    #expect(workspace.sidebar.pins.contains(trail.id))
    try sidebarButton("Unpin").performClick(nil)
    try respond("Unpin")
    #expect(!workspace.sidebar.pins.contains(trail.id))

    try enable("Confirm chat archiving")
    workspace.performSidebarAction("Archive", chats: [trail])
    try respond("Cancel")
    #expect(workspace.archived.isEmpty)
    let inlineArchive = try sidebarButton("Archive")
    inlineArchive.mouseEntered(with: hover)
    inlineArchive.performClick(nil)
    #expect(inlineArchive.accessibilityLabel() == "Confirm archive")
    #expect(workspace.archived.isEmpty)
    inlineArchive.performClick(nil)
    let archived = try #require(try await states.next())
    #expect(!archived.chats.contains { $0.id == trail.id })

    try enable("Confirm chat deletion")
    workspace.performSidebarAction("Delete…", chats: [notes])
    try respond("Cancel")
    workspace.performSidebarAction("Delete…", chats: [notes])
    try respond("Delete")
    let deleted = try #require(try await states.next())
    #expect(!deleted.chats.contains { $0.id == notes.id })
  }
}

extension GeneralSettingsTests {
  @Test func generalSearchClearsAndShowsLocalizedEmptyState() throws {
    var preferences = Preferences()
    preferences.language = "fr"
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    let window = settingsWindow(settings)
    defer { window.close() }
    #expect(settings.search.placeholderString == "Rechercher")
    settings.search.stringValue = "Apparence"
    settings.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: settings.search))
    #expect(controls(settings.selection).contains { $0.accessibilityLabel() == "Apparence" })
    #expect(settings.searchHint.isHidden)
    settings.search.stringValue = "trail-map-field-notes"
    settings.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: settings.search))
    #expect(controls(settings.selection).compactMap { $0 as? NSTextField }
      .contains { $0.stringValue == "Aucun paramètre trouvé" })
    let clear = try #require(controls(settings).compactMap { $0 as? ActionButton }
      .first { $0 === settings.clearSearch })
    clear.performClick(nil)
    #expect(settings.search.stringValue.isEmpty)
    #expect(!settings.searchHint.isHidden)
  }

  @Test func unknownLanguageUsesSystemAndLanguageChoicesKeepEndonyms() throws {
    var preferences = Preferences()
    preferences.language = "field-notes"
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    let choice = try #require(controls(settings).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Language" })
    #expect(choice.titleOfSelectedItem == "System default")
    #expect(choice.itemTitles.contains("中文（简体）"))
    #expect(choice.itemTitles.contains("Português (Brasil)"))
    let defaults = try JSONEncoder().encode(Preferences())
    var legacyValues = try #require(JSONSerialization.jsonObject(with: defaults) as? [String: Any])
    legacyValues["quitShortcut"] = "double-click"
    let legacy = try Preferences.decodeSaved(JSONSerialization.data(withJSONObject: legacyValues))
    #expect(legacy.confirmQuit == .doublePress)
  }
}

@Test @MainActor func theQuitHintFitsInEveryLanguage() {
  let before = NativeStrings.choice
  defer { NativeStrings.choice = before }
  var seen = Set<String>()
  for language in NativeStrings.languages {
    NativeStrings.choice = language
    for source in ["Hold \u{2318}Q or press twice to quit", "Press \u{2318}Q again to quit"] {
      let words = NativeStrings.text(source)
      seen.insert(words)
      for room: CGFloat in [300, 468, 1168] {
        let hint = QuitHint(words, style: Style(Preferences()), room: room)
        let frame = hint.label.frame
        let needed = hint.label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: frame.width, height: 1000)) ?? .zero
        #expect(hint.frame.width <= room && needed.width <= frame.width && needed.height <= frame.height, "\(language) \(room)")
      }
    }
  }
  #expect(seen.count == 2 * NativeStrings.languages.count)
}

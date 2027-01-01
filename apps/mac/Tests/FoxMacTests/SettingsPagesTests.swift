import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized)
@MainActor
struct SettingsPagesTests {
  private func value(_ json: String) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) }

  @Test func providerStatusGivesAReasonAndANextStep() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    fixture.settings.hostState.provider = "claude"
    fixture.settings.redrawHostPage()
    #expect(fixture.texts.contains("Unavailable"))
    #expect(fixture.texts.contains { $0.contains("exit code 1") })
    fixture.settings.hostState.provider = "opencode"
    fixture.settings.redrawHostPage()
    #expect(fixture.texts.contains { $0.contains("command-line tool wasn't found") })
    #expect(fixture.views(NSButton.self).contains { ["Install OpenCode", "Set up OpenCode"].contains($0.accessibilityLabel()) })
    let summary = ProviderSummary(try value(#"{"instanceId":"x","driver":"codex","installed":true,"status":"error"}"#))
    #expect(summary.headline == "Unavailable")
    #expect(summary.detail == "The provider failed its startup checks.")
    #expect(ProviderSummary(try value(#"{"instanceId":"x","installed":true,"status":"ready","auth":{"status":"unauthenticated"}}"#)).headline == "Not signed in")
    let old = ProviderSummary(try value(#"{"instanceId":"x","installed":true,"status":"ready","installedVersion":"0.1.0","auth":{"status":"authenticated"},"compatibilityAdvisory":{"status":"broken"}}"#))
    #expect(old.headline == "Too old" && old.detail == "Update it to use it in new chats." && !old.ready)
  }

  @Test func bundledCodexShowsItsCheckAndWhereItComesFrom() throws {
    let pending = ProviderSummary(try value(#"{"instanceId":"codex","driver":"codex","installed":true,"status":"warning","executable":{"path":"/Fox/engine/bin/codex","source":"bundled"}}"#))
    #expect(pending.headline == "Checking…")
    #expect(pending.executablePath == "/Fox/engine/bin/codex")
    #expect(pending.origin == "Comes with Fox")
    let failed = ProviderSummary(try value(#"{"instanceId":"codex","driver":"codex","installed":true,"status":"error","message":"Codex could not start.","executable":{"path":"/Fox/engine/bin/codex","source":"bundled"}}"#))
    #expect(failed.headline == "Unavailable")
    #expect(failed.detail == "Codex could not start.")
  }

  @Test func failedBundledCodexCanBeCheckedAgainWithoutChangingTheFoxDBSetting() async throws {
    let provider = try value(#"[{"instanceId":"codex","driver":"codex","displayName":"Codex","enabled":true,"installed":true,"version":"0.180.0","status":"error","auth":{"status":"unknown"},"models":[],"executable":{"path":"/Fox/engine/bin/codex","source":"bundled"}}]"#)
    let fixture = try SettingsPagesFixture(changes: ["providers": provider])
    await fixture.open(.agents)
    let retry = try #require(fixture.views(NSButton.self).first { $0.title == "Try again" })
    let foxdb = try #require(fixture.views(SettingsSwitch.self).first { $0.accessibilityLabel() == "Use FoxDB" })
    #expect(foxdb.state == .on && foxdb.isEnabled)
    retry.performClick(nil)
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("server.refreshProviders").last?["instanceId"] == .string("codex"))
    #expect(await fixture.host.requests("server.updateSettings").isEmpty)
    #expect(ProviderSummary.isNewer("0.10.0", than: "v0.9.0"))
    #expect(!ProviderSummary.isNewer("0.9.0-preview", than: "v0.9.0"))
  }

  @Test func pagesTheServerDoesNotOfferStayHidden() async throws {
    func names(_ fixture: SettingsPagesFixture) -> [String] {
      fixture.settings.selection.subviews.compactMap { $0.accessibilityLabel() }
    }
    let full = try SettingsPagesFixture()
    await full.settings.checkOfferedPages()
    #expect(names(full).contains("Decision engine") && names(full).contains("Local models"))
    let fixture = try SettingsPagesFixture(missing: ["decisionEngine.status"])
    await fixture.settings.checkOfferedPages()
    #expect(!names(fixture).contains("Decision engine") && !names(fixture).contains("Local models"))
    #expect(names(fixture).contains("Learning"))
    fixture.settings.search.stringValue = "decision engine"
    #expect(fixture.settings.visiblePages.isEmpty)
    fixture.settings.search.stringValue = ""
    await fixture.open(.decisionEngine)
    #expect(fixture.settings.page == .agents)
  }

  @Test func aPageOpenedBeforeTheAnswerGivesWay() async throws {
    let fixture = try SettingsPagesFixture(missing: ["decisionEngine.status"])
    await fixture.open(.localModels)
    await fixture.settings.checkOfferedPages()
    #expect(fixture.settings.page == .agents)
  }

  @Test func newProjectsNameTheFolderTheyReallyGoTo() async throws {
    let fixture = try SettingsPagesFixture(changes: ["newProjectsRoot": .string("/sample/fox/projects")])
    await fixture.open(.threads)
    #expect(fixture.texts.contains("New projects go to"))
    #expect(fixture.texts.contains("/sample/fox/projects"))
    #expect(!fixture.texts.contains("New projects start in"))
    #expect(fixture.texts.contains("Add project opens in"))
  }

  @Test func providerChangesReadTheStoredInstanceFirst() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    try fixture.press("Enable Codex")
    await fixture.settings.hostState.write?.value
    let sent = try #require(await fixture.host.requests("server.updateSettings").last?["providerInstanceMutation"])
    #expect(sent["instanceId"]?.string == "codex")
    #expect(sent["instance"]?["enabled"] == .bool(false))
    #expect(sent["instance"]?["config"]?["binaryPath"] == .string("codex"))
    #expect(sent["instance"]?["usageAccess"] == .string("allowed"))
  }

  @Test func antigravityHasItsOtherWaysToSignIn() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    fixture.settings.hostState.provider = "antigravity"
    fixture.settings.redrawHostPage()
    for title in ["Sign-in method", "API key", "Google Cloud project", "Google Cloud region"] {
      #expect(fixture.texts.contains(title), "\(title)")
    }
    #expect(fixture.texts.contains("Hidden") && !fixture.texts.contains("saved"))
    let choice = try #require(fixture.views(NSPopUpButton.self).first { $0.accessibilityLabel() == "Sign-in method" })
    #expect(choice.itemTitles == ["Google account", "Gemini Enterprise", "Gemini API key", "Agent Platform (Vertex AI)"])
    #expect(choice.titleOfSelectedItem == "Agent Platform (Vertex AI)")
    try fixture.press("Remove API key")
    await fixture.settings.hostState.write?.value
    let sent = await fixture.host.requests("server.updateSettings").last?["providerInstanceMutation"]?["instance"]?["config"]
    #expect(sent == .object(["authMethod": .string("agent-platform"), "gcpProject": .string("trail-map")]))
    #expect(Settings.antigravityFields("oauth-personal").isEmpty)
    #expect(Settings.antigravityFields("oauth-business") == ["gcpProject", "gcpLocation"])
    #expect(Settings.antigravityFields("gemini-api-key") == ["apiKey"])
  }

  @Test func servicesNeedAnAddressAndSendTheirWholeEntry() async throws {
    func problem(_ kind: String, _ address: String, _ secret: String = "", keeps: Bool = false) -> String? {
      Settings.serviceProblem(kind: kind, address: address, secret: secret, keepsKey: keeps, taken: false)
    }
    #expect(problem("cliproxy", "hub.example") != nil)
    #expect(problem("cliproxy", "https://sam:word@hub.example", "k") != nil)
    #expect(problem("cliproxy", "https://hub.example") == "Enter the management key.")
    #expect(problem("cliproxy", "https://hub.example", keeps: true) == nil)
    #expect(problem("http", "https://hub.example") == nil)
    #expect(problem("local", "") == nil)
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    try fixture.press("Enable Ollama")
    await fixture.settings.hostState.write?.value
    let sent = await fixture.host.requests("server.updateSettings").last?["patch"]?["textGenerators"]?["text-1"]?["update"]
    #expect(sent?["enabled"] == .bool(false))
    #expect(sent?["baseUrl"]?.string == "http://localhost:11434/v1")
  }

  @Test func connectionsOffersControlFox() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.computers)
    #expect(fixture.texts.contains("Let another agent control Fox"))
  }

  @Test func thisComputerHasItsNameInPlaceOfAnAddress() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.computers)
    #expect(fixture.settings.projectTargets.first?.label == "Studio Mac")
    #expect(!Settings.thisComputer.isEmpty)
    for page in Settings.pages {
      await fixture.open(page)
      #expect(!fixture.texts.contains("127.0.0.1"), "\(page)")
    }
  }

  @Test func schedulesReadAndWriteEveryNativeKind() throws {
    func refs(_ json: String) throws -> [Branch] { try JSONDecoder().decode([Branch].self, from: Data(json.utf8)) }
    let monday = try value(#"{"type":"fixed_time","timeOfDay":"09:30","weekdays":[1,2,3,4,5]}"#)
    #expect(ScheduleText.timing(monday) == "Weekdays at 09:30")
    let style = Style(Preferences())
    #expect(ScheduleTime(monday, style: style).value == monday)
    let interval = ScheduleTime(ScheduleText.examples[2].schedule, style: style)
    #expect(interval.value == ScheduleText.examples[2].schedule)
    #expect(interval.count.stringValue == "6")
    interval.count.stringValue = "0"
    #expect(interval.value == nil)
    interval.count.stringValue = "9000000000000000000"
    #expect(interval.value == nil)
    let twoDays = try value(#"{"type":"fixed_time","timeOfDay":"07:05","weekdays":[1,3]}"#)
    #expect(ScheduleTime(twoDays, style: style).value == twoDays)
    let past = ScheduleTime(try value(#"{"type":"once","runAt":"2020-01-01T09:00:00Z"}"#), style: style)
    #expect(past.value == nil)
    past.moment.dateValue = Date(timeIntervalSince1970: 4_070_941_200)
    #expect(past.value == .object(["type": .string("once"), "runAt": .string("2099-01-01T09:00:00Z")]))
    #expect(ScheduleText.timing(ScheduleText.examples[2].schedule) == "Every 6 hours")
    #expect(ScheduleText.base(try refs(#"[{"name":"origin/main","current":false},{"name":"trunk","current":false,"isDefault":true}]"#)) == "trunk")
    #expect(ScheduleText.base(try refs(#"[{"name":"origin/master","current":false}]"#)) == "origin/master")
    #expect(ScheduleText.base([]) == "main")
  }

  @Test func blockedNotificationsAreNamedAboveTheAlerts() throws {
    let fixture = try SettingsPagesFixture(), line = "macOS blocks Fox’s notifications."
    defer { fixture.settings.acceptAlertPermission(.authorized) }
    fixture.settings.select(.general)
    #expect(!fixture.texts.contains(line))
    fixture.settings.acceptAlertPermission(.denied)
    let texts = fixture.texts
    let place = try #require(texts.firstIndex(of: line))
    #expect(place < (try #require(texts.firstIndex(of: AttentionKind.allCases[0].settingTitle))))
    fixture.settings.acceptAlertPermission(.notDetermined)
    #expect(!fixture.texts.contains(line))
    #expect(pageViews(fixture.settings).compactMap { $0 as? NSButton }
      .contains { $0.accessibilityLabel() == "Allow Notifications" })
  }

  @Test func theNextRunSkipsPastTimesAndDaysOff() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    let friday = try #require(settingsDate("2027-01-01T10:00:00Z"))
    let weekdays = try value(#"{"type":"fixed_time","timeOfDay":"09:30","weekdays":[1,2,3,4,5]}"#)
    let daily = try value(#"{"type":"fixed_time","timeOfDay":"10:30"}"#)
    #expect(ScheduleText.next(weekdays, after: friday, calendar: calendar) == settingsDate("2027-01-04T09:30:00Z"))
    #expect(ScheduleText.next(daily, after: friday, calendar: calendar) == settingsDate("2027-01-01T10:30:00Z"))
    #expect(ScheduleText.next(try value(#"{"type":"interval","everyMs":3600000}"#), after: friday) == friday.addingTimeInterval(3600))
  }

  @Test func scheduledTasksRunPauseAndDelete() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.scheduling)
    #expect(fixture.texts.contains("Nightly dependency check"))
    try fixture.press("Enable Nightly dependency check")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("scheduledTasks.setEnabled").last == ["id": .string("nightly"), "enabled": .bool(false)])
    try fixture.press("Run now Watch flaky tests")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("scheduledTasks.runNow").last == ["id": .string("flaky")])
    let empty = try SettingsPagesFixture(changes: ["scheduledTasks.subscribe": .object(["tasks": .array([])])])
    await empty.open(.scheduling)
    #expect(empty.texts.contains("No scheduled tasks yet"))
    #expect(empty.texts.contains("Triage new issues"))
  }

  @Test func cleanupRulesKeepTheOtherRules() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.worktrees)
    try fixture.press("Delete merged folder copies")
    await fixture.settings.hostState.write?.value
    let patch = try #require(await fixture.host.requests("server.updateSettings").last?["patch"])
    #expect(patch["storageCleanup"]?["worktreeOnMerge"] == .bool(true))
  }

  @Test func archivedChatsCanBeSearched() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.archived)
    #expect(fixture.texts.contains("Compare tile servers"))
    let search = try #require(fixture.views(SettingsField.self).first { $0.accessibilityLabel() == "Search archived chats" })
    search.stringValue = "region"
    search.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: search))
    #expect(!fixture.texts.contains("Compare tile servers"))
    #expect(fixture.texts.contains("Sort notes by region"))
  }

  @Test func traceListsShowAllReturnedStepsAndSayWhenIncomplete() async throws {
    func entries(_ name: String) -> JSONValue {
      .array((1...11).map { i in
        .object(["name": .string("\(name) \(i)"), "durationMs": .number(450),
          "traceId": .string("trace-\(i)"), "cause": .string("Read failed")])
      })
    }
    let fixture = try SettingsPagesFixture(changes: ["server.getTraceDiagnostics": .object([
      "failureCount": .number(11), "slowSpanCount": .number(11), "slowSpanThresholdMs": .number(400),
      "partialFailure": .object(["_tag": .string("Some"), "value": .bool(true)]),
      "latestFailures": entries("Failed step"), "slowestSpans": entries("Slow step"),
    ])])
    await fixture.open(.diagnostics)
    try fixture.press("Latest failures")
    try fixture.press("Slowest steps")
    #expect(fixture.texts.contains("Failed step 11"))
    #expect(fixture.texts.contains("Slow step 11"))
    #expect(fixture.texts.contains("Some trace files could not be read."))
  }

  @Test func anArchivedChatOpensWithAClickAndIsDeletedOnlyFromTheMenu() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.archived)
    let row = try #require(fixture.views(ArchivedChatRow.self).first {
      $0.accessibilityLabel()?.hasPrefix("Compare tile servers") == true
    })
    #expect(!fixture.views(NSButton.self).contains { $0.accessibilityLabel()?.hasPrefix("Delete") == true })
    #expect(row.menu?.items.filter { !$0.isSeparatorItem }.map(\.title) == ["Open", "Restore", "Delete…"])
    row.performClick(nil)
    #expect(fixture.workspace.tabs.layouts.values.contains { $0.leaves.contains(.chat("old")) })
  }

  @Test func failedWriteSaysSoAndKeepsThePage() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.maintenance)
    await fixture.host.failNext("server.updateSettings")
    try fixture.press("Keep awake while agents work")
    await fixture.settings.hostState.write?.value
    #expect(fixture.settings.notice.stringValue == "Not saved. Check the connection and try again.")
    #expect(try fixture.rows.scrollOffset(for: "Keep awake while agents work") != nil)
  }

  @Test func offlinePagesSayWhichComputerIsMissing() throws {
    let fixture = try SettingsPagesFixture()
    fixture.workspace.connected = false
    for page: Settings.Page in [.maintenance, .learning, .tools, .localModels, .scheduling] {
      fixture.settings.select(page)
      #expect(fixture.texts.contains("Computer disconnected"), "\(page)")
    }
  }

  @Test func terminalLookHasSquareCornersInSettingsDialogsAndSearch() async throws {
    var preferences = Preferences()
    preferences.appLook = .terminal
    let fixture = try SettingsPagesFixture(preferences)
    func round(_ view: NSView) -> [String] {
      func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
      return all(view).filter { !$0.isHiddenOrHasHiddenAncestor && ($0.layer?.cornerRadius ?? 0) > 1 }
        .map { "\(type(of: $0)) \($0.accessibilityLabel() ?? "") \($0.frame)" }
    }
    for page in Settings.pages {
      await fixture.open(page)
      #expect(fixture.settings.subviews.flatMap(round) == [], "\(page)")
    }
    let style = fixture.workspace.s
    #expect(round(Palette(style, [Command("Chats", "One") {}], "Search")) == [])
    let form = SettingsForm(style, title: "New task", verb: "Create task")
    form.field("Name", value: "Nightly check")
    form.finish { nil }
    form.dialog.layout()
    #expect(try round(#require(form.dialog.panel.contentView)) == [])
  }

  @Test func aPageThatWasSeenIsThereAtOnceAndLateDataMovesNothing() async throws {
    let fixture = try SettingsPagesFixture()
    for page in Settings.pages where page != .keyboard { await fixture.open(page) }
    var slow: [String] = []
    for page in Settings.pages where fixture.settings.isHostPage || page != .projects {
      let start = ContinuousClock.now
      fixture.settings.select(page)
      fixture.settings.layoutSubtreeIfNeeded()
      let time = ContinuousClock.now - start
      if time > .milliseconds(50) { slow.append("\(page) \(time)") }
      guard fixture.settings.isHostPage else { continue }
      let before = try fixture.rows.placement
      await fixture.open(page)
      #expect(try fixture.rows.placement == before, "\(page)")
    }
    print("SETTINGS PAGES OVER 50 MS: \(slow)")
  }

  #if !FOX_STORE
    @Test func aCheckThatGoesOnWithoutItsWindowIsNamedInSettings() async throws {
      let fixture = try SettingsPagesFixture()
      let remote = try RemoteServer(base: #require(URL(string: "https://example.invalid")), credential: .stored,
        model: .init(instanceId: "codex", model: "gpt-5.4"))
      let app = Application(server: FixtureServer(), live: false)
      fixture.workspace.owner = app
      let setup = app.setup(for: remote)
      #expect(fixture.settings.checkNote(remote, "antigravity") == nil)
      setup.model.checks["antigravity"] = .running
      #expect(fixture.settings.checkNote(remote, "antigravity") == "Checking your sign-in…")
      setup.model.checks["antigravity"] = .failed("Sign-in failed. Start again.")
      #expect(fixture.settings.checkNote(remote, "antigravity") == "Sign-in failed. Start again.")
      let other = try RemoteServer(base: #require(URL(string: "https://example.invalid")), credential: .stored,
        model: .init(instanceId: "codex", model: "gpt-5.4"))
      setup.model.focused = try AgentSignInTests.row("codex")
      #expect(fixture.settings.checkNote(other, "antigravity") == nil)
      #expect(fixture.settings.checkNote(remote, "antigravity") == "Sign-in failed. Start again.", "Another computer changes nothing here.")
    }

    @Test func refusedPermissionHasItsOwnAction() async throws {
      let fixture = try SettingsPagesFixture()
      let remote = try RemoteServer(base: #require(URL(string: "https://example.invalid")), credential: .stored,
        model: .init(instanceId: "codex", model: "gpt-5.4"))
      let app = Application(server: FixtureServer(), live: false)
      fixture.settings.select(.permissions)
      let rows = try fixture.rows
      fixture.settings.permissionRows(fixture.settings.hostPage(rows),
        answers: ["notifications": "Refused", "microphone": "Granted"], setup: EngineSetup(app, server: remote, local: true))
      let labels = fixture.views(NSButton.self).compactMap { $0.accessibilityLabel() }
      #expect(labels.contains("Open System Settings Notifications"))
      #expect(!labels.contains("Allow Microphone"))
      #expect(fixture.texts.contains { $0.contains("Refused") })
      let allowed = fixture.views(NSTextField.self).filter { $0.accessibilityLabel() == "Allowed" }
      #expect(allowed.map(\.stringValue) == ["✓ Allowed"] && allowed.first?.textColor == fixture.workspace.s.green)
    }
  #endif

  @Test func pairingShowsEachStep() async throws {
    let fixture = try SettingsPagesFixture()
    let form = PairingForm(fixture.workspace.s, language: nil) { _, _ in }
    func texts() -> [String] {
      func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
      return all(form.dialog.panel.contentView!).compactMap { ($0 as? NSTextField)?.stringValue }
    }
    form.render()
    #expect(texts().contains("Add a computer"))
    form.update(try value(#"{"step":"code","code":"ABCDEFGH","addresses":["192.168.1.20"]}"#))
    #expect(texts().contains("ABCD-EFGH"))
    form.update(try value(#"{"step":"confirm","other":{"label":"Field laptop"},"digits":"482913","showedCode":true,"asked":"workers"}"#))
    #expect(texts().contains("482913") && texts().contains("Pair with Field laptop?"))
    #expect(PairingForm.failure(try value(#"{"step":"failed","reason":"wrong_code","triesLeft":2}"#)) == "The code is wrong. 2 tries left.")
  }

  @Test func aFoundComputerNeedsOnlyItsCode() async throws {
    let fixture = try SettingsPagesFixture()
    var sent: [(String, [String: JSONValue])] = [], links: [URL] = []
    let form = PairingForm(fixture.workspace.s, language: nil, link: { links.append($0) }) { sent.append(($0, $1)) }
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    func views() -> [NSView] { all(form.dialog.panel.contentView!) }
    func press(_ title: String) throws {
      try #require(views().compactMap { $0 as? ActionButton }.first { $0.title == title || $0.accessibilityLabel() == title }, Comment(rawValue: title)).performClick(nil)
    }
    func type(_ text: String, in label: String) throws {
      let field = try #require(views().compactMap { $0 as? NSTextField }.first { $0.accessibilityLabel() == label }, Comment(rawValue: label))
      field.stringValue = text
      field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
    }
    form.render()
    form.accept([NearbyComputer(id: "laptop", name: "Field laptop", address: "192.168.1.20:4010")])
    try press("Field laptop, 192.168.1.20:4010")
    #expect(!views().contains { $0.accessibilityLabel() == "Address or pairing link" })
    try press("Next")
    #expect(sent.isEmpty)
    try type("abcd-efgh", in: "Code")
    try press("Next")
    for _ in 0..<20 where sent.isEmpty { await Task.yield() }
    #expect(sent.map(\.0) == ["pairing.join"])
    #expect(sent.first?.1 == ["code": .string("abcdefgh"), "address": .string("192.168.1.20:4010")])

    try press("Back")
    try press("It is not here")
    try type("https://trail-map.example/pair#token=sample", in: "Address or pairing link")
    try press("Next")
    #expect(links.map(\.absoluteString) == ["https://trail-map.example/pair#token=sample"])
    #expect(sent.count == 1)
  }

  @Test func addComputerFindsNamesAddressesAndCodes() throws {
    let fixture = try SettingsPagesFixture()
    var links: [URL] = []
    let form = PairingForm(fixture.workspace.s, language: nil, link: { links.append($0) }) { _, _ in }
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    func field(_ label: String) -> NSTextField? {
      all(form.dialog.panel.contentView!).compactMap { $0 as? NSTextField }.first { $0.accessibilityLabel() == label }
    }
    func press(_ title: String) throws {
      let button = all(form.dialog.panel.contentView!).compactMap { $0 as? ActionButton }.first { $0.title == title || $0.accessibilityLabel() == title }
      try #require(button, Comment(rawValue: title)).performClick(nil)
    }
    func find(_ text: String) throws {
      let input = try #require(field("Name, address or code"))
      input.stringValue = text
      input.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: input))
      try press("Next")
    }

    form.render()
    form.accept([NearbyComputer(id: "laptop", name: "Field laptop", address: "192.168.1.20:4010")])
    try find(" field LAPTOP ")
    #expect(field("Code") != nil)
    #expect(field("Address or pairing link") == nil)
    try press("Back")

    try find("ABCD-EFGH-JKLM")
    #expect(field("Code") == nil)
    try press("It is not here")
    #expect(field("Address or pairing link") != nil)
    #expect(field("Code")?.stringValue == "ABCD-EFGH-JKLM")
    try press("Back")

    try find("ABCD-EFGH-JKLM")
    try press("Field laptop, 192.168.1.20:4010")
    #expect(field("Code")?.stringValue == "ABCD-EFGH-JKLM")
    #expect(field("Address or pairing link") == nil)
    try press("Back")

    try find("https://laptop.example")
    #expect(field("Address or pairing link")?.stringValue == "https://laptop.example")
    #expect(field("Code")?.stringValue == "")
    try press("Back")

    form.accept([
      NearbyComputer(id: "laptop", name: "Laptop", address: "laptop.local"),
      NearbyComputer(id: "other", name: "Laptop", address: "laptop.example"),
    ])
    try find("Laptop")
    #expect(field("Code") == nil)
    try press("Laptop, laptop.example")
    #expect(field("Code") != nil)
    try press("Back")

    try find("https://laptop.example/pair#token=sample")
    #expect(links.isEmpty)
    try press("Next")
    #expect(links.map(\.absoluteString) == ["https://laptop.example/pair#token=sample"])
  }

  @Test func ambiguousComputerResultsFollowDiscovery() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let fixture = try SettingsPagesFixture()
    let form = PairingForm(fixture.workspace.s, language: nil) { _, _ in }
    let first = NearbyComputer(id: "one", name: "Laptop", address: "one.local")
    let second = NearbyComputer(id: "two", name: "Laptop", address: "two.local")
    let third = NearbyComputer(id: "three", name: "Laptop", address: "three.local")
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    func controls() -> [NSView] { all(form.dialog.panel.contentView!) }
    form.render()
    form.accept([first, second])
    let field = try #require(controls().compactMap { $0 as? NSTextField }
      .first { $0.accessibilityLabel() == "Name, address or code" })
    field.stringValue = "Laptop"
    field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
    try #require(controls().compactMap { $0 as? ActionButton }.first { $0.title == "Next" }).performClick(nil)
    form.accept([first, third])
    #expect(controls().contains { $0.accessibilityLabel()?.contains("three.local") == true || $0.toolTip == "three.local" })
  }

  @Test func localModelRowOffersOneNextStep() throws {
    let status = try value(#"{"runner":"stopped","hardware":{"platform":"apple-silicon"},"settings":{"kinds":{}},"trials":[],"models":[]}"#)
    func row(_ state: String, _ fit: String = #"{"compatible":true}"#) throws -> LocalModelRow {
      LocalModelRow(status: status, model: try value(
        #"{"entry":{"id":"small","name":"Small","files":[{"bytes":1000000000}],"license":"apache-2.0"},"fit":\#(fit),"download":{"state":"\#(state)"}}"#))
    }
    #expect(try row("not-installed").button?.title == "Download")
    #expect(try row("downloading").button?.title == "Pause")
    #expect(try row("installed").button?.title == "Try on this Mac")
    #expect(try row("not-installed", #"{"compatible":false}"#).button?.enabled == false)
  }

  @Test func learningGroupsRulesByWhatAPersonCanDo() throws {
    let page = LearningPage(try value(
      #"{"mode":"ask","entries":[],"lessons":[{"id":"1","text":"A","project":"trail-map","on":false},{"id":"2","text":"B","project":"trail-map","on":true},{"id":"3","text":"C","project":"trail-map","on":false,"disabled":true}]}"#))
    #expect(page.shown.map(\.title) == ["Suggested rules", "Rules in use"])
    #expect(page.shown[0].rows[0].acts.map(\.action) == ["use-lesson", "disable-lesson"])
    #expect(page.advanced.map(\.title) == ["Removed rules"])
  }
}

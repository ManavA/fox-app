import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

enum RowAct: Sendable { case press, pick(String), type(String) }

struct RowCase: Sendable, CustomTestStringConvertible {
  let page: Settings.Page
  let label: String
  let act: RowAct
  let patch: String
  var settings = "{}"
  init(_ page: Settings.Page, _ label: String, _ act: RowAct, _ patch: String, settings: String = "{}") {
    (self.page, self.label, self.act, self.patch, self.settings) = (page, label, act, patch, settings)
  }
  var testDescription: String { page.rawValue + ": " + label }
}

@MainActor @Suite(.serialized) struct SettingsRowTests {
  static func json(_ text: String) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) }

  private func open(_ fixture: SettingsPagesFixture, _ page: Settings.Page) async {
    await fixture.open(page)
    for fold in ["Advanced", "Submodules"] { fixture.settings.hostState.open.insert(page.rawValue + "|" + fold) }
    fixture.settings.redrawHostPage()
    fixture.settings.layoutSubtreeIfNeeded()
  }

  private func act(_ act: RowAct, _ label: String, in fixture: SettingsPagesFixture) throws {
    switch act {
    case .press:
      guard let control = fixture.views(SettingsSwitch.self).first(where: { $0.accessibilityLabel() == label }) else { return try fixture.press(label) }
      #expect(control.isEnabled, Comment(rawValue: label))
      control.performClick(nil)
    case .pick(let title):
      let choice = try #require(fixture.views(Choice.self).first { $0.accessibilityLabel() == label }, Comment(rawValue: label))
      #expect(choice.isEnabled && choice.itemTitles.contains(title), Comment(rawValue: label))
      choice.selectItem(withTitle: title)
      choice.sendAction(choice.action, to: choice.target)
    case .type(let text):
      let field = try #require(fixture.views(SettingsField.self).first { $0.accessibilityLabel() == label }, Comment(rawValue: label))
      #expect(field.isEnabled && field.accepts(text), Comment(rawValue: label))
      field.stringValue = text
      field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: field))
    }
  }

  nonisolated static let serverRows: [RowCase] = [
    .init(.threads, "Add project opens in", .type("~/work"), #"{"addProjectBaseDirectory":"~/work"}"#),
    .init(.threads, "Sort clones by website and owner", .press, #"{"ghqCloneLayout":true}"#),
    .init(.threads, "Model", .pick("Codex · GPT-5.4 mini"), #"{"defaultModelSelection":{"instanceId":"codex","model":"gpt-5.4-mini"}}"#),
    .init(.threads, "Permissions", .pick("Supervised"), #"{"defaultRuntimeMode":"approval-required"}"#),
    .init(.threads, "Add option snooze", .press,
      #"{"snoozePresets":[{"kind":"after","minutes":60},{"kind":"after","minutes":30}]}"#, settings: #"{"snoozePresets":[{"kind":"after","minutes":60}]}"#),
    .init(.threads, "Amount, option 1", .type("3"), #"{"snoozePresets":[{"kind":"after","minutes":180}]}"#,
      settings: #"{"snoozePresets":[{"kind":"after","minutes":60}]}"#),
    .init(.threads, "Remove option 1", .press, #"{"snoozePresets":[{"kind":"at","day":"monday","time":"09:00"}]}"#,
      settings: #"{"snoozePresets":[{"kind":"after","minutes":60},{"kind":"at","day":"monday","time":"09:00"}]}"#),
    .init(.threads, "At a limit", .pick("Wait"), #"{"atUsageLimit":"wait"}"#),
    .init(.threads, "Swarm workers", .pick("Codex · GPT-5.4"), #"{"swarmWorkerModelSelection":{"instanceId":"codex","model":"gpt-5.4"}}"#),
    .init(.threads, "Tell both agents about clashes automatically", .press, #"{"swarmTellClashes":true}"#),
    .init(.threads, "Accept workers from paired computers", .press, #"{"acceptRemoteSwarmWorkers":true}"#),
    .init(.threads, "Agents working at once", .type("4"), #"{"swarmWorkerLimit":4}"#),
    .init(.threads, "Levels of agents in a group", .type("1"), #"{"swarmDepthLimit":1}"#),
    .init(.threads, "Merged chats are done", .press, #"{"sidebarAutoSettleOnMerge":false}"#),
    .init(.threads, "Quiet chats are done", .press, #"{"sidebarAutoSettleAfterDays":null}"#),
    .init(.threads, "Quiet days before a chat is done", .type("12"), #"{"sidebarAutoSettleAfterDays":12}"#),
    .init(.threads, "Keep chats with an open pull request", .press, #"{"sidebarAutoSettleKeepPullRequests":true}"#),
    .init(.threads, "Suggest the next message", .press, #"{"promptSuggestionsEnabled":false}"#),
    .init(.threads, "Show answers", .pick("Wait for the full response"), #"{"responseStreamingMode":"turn"}"#),
    .init(.agents, "Update agent programs by themselves", .press, #"{"autoUpdateProviders":true}"#),
    .init(.agents, "Shorten long idle chats", .pick("Never"), #"{"idleCompaction":"off"}"#),
    .init(.agents, "fox-db for every agent", .press, #"{"foxdbForAgents":false}"#),
    .init(.agents, "Fox skills", .press, #"{"claudeFoxDevEnabled":false}"#),
    .init(.agents, "Fox tools in native tabs", .press, #"{"nativeTerminalFoxTools":false}"#),
    .init(.maintenance, "Look for agent updates", .press, #"{"enableProviderUpdateChecks":false}"#),
    .init(.maintenance, "Continue chats after restarts", .press, #"{"continueThreadsAfterServerUpdate":false}"#),
    .init(.maintenance, "Keep terminals running when Fox restarts", .press, #"{"terminalHost":true}"#),
    .init(.maintenance, "Agent feedback", .pick("Off"), #"{"agentFeedback":{"mode":"off"}}"#),
    .init(.worktrees, "Folder copy location", .type("/sample/copies"), #"{"worktreesDirectory":"/sample/copies"}"#),
    .init(.worktrees, "Start from remote", .press, #"{"newWorktreesStartFromOrigin":false}"#),
    .init(.worktrees, "Branch names", .pick("Semantic"), #"{"branchNamingMode":"semantic"}"#),
    .init(.worktrees, "Branch prefix", .type("trail"), #"{"branchNamePrefix":"trail"}"#),
    .init(.worktrees, "Delete folder copies with deleted chats", .press, #"{"storageCleanup":{"worktreeOnDelete":false}}"#),
    .init(.worktrees, "Delete inactive folder copies, in days", .type("9"), #"{"storageCleanup":{"worktreeAfterDays":9}}"#),
    .init(.worktrees, "Delete inactive folder copies", .press, #"{"storageCleanup":{"worktreeAfterDays":null}}"#),
    .init(.worktrees, "Delete folder copies of done chats", .press, #"{"storageCleanup":{"worktreeSettledAfterDays":30}}"#),
    .init(.worktrees, "Delete unchanged folder copies", .press, #"{"storageCleanup":{"worktreeUnchanged":true}}"#),
    .init(.labs, "Chat groups", .press, #"{"threadGroupsEnabled":false}"#),
    .init(.labs, "Guest links", .press, #"{"guestSharingEnabled":true}"#),
    .init(.labs, "Skipped runs kept", .type("25"), #"{"workflowSkippedRunsKept":25}"#),
    .init(.labs, "Shorten chats in the background", .press, #"{"backgroundCompactionEnabled":true}"#),
    .init(.labs, "Fast folder copies", .press, #"{"fastWorktreeCheckout":true}"#),
    .init(.labs, "Delete old tool calls", .press, #"{"deleteOldToolCalls":true}"#),
    .init(.voice, "Model that tidies dictated text", .pick("Codex · GPT-5.4 mini"),
      #"{"speechPostProcessingModelSelection":{"instanceId":"codex","model":"gpt-5.4-mini"}}"#,
      settings: #"{"speechPostProcessingModelSelection":{"instanceId":"codex","model":"gpt-5.4"}}"#),
    .init(.browser, "Use devices", .press, #"{"enableDeviceSupport":true}"#),
    .init(.browser, "Agents can use devices", .press, #"{"enableAgentDeviceAccess":true}"#),
    .init(.permissions, "Computer control", .press, #"{"enableComputerControl":false}"#),
    .init(.permissions, "Computer control for Codex", .pick("Codex's own"), #"{"ownComputerControl":["codex"]}"#),
  ]

  @Test(arguments: serverRows) func aRowSavesItsSettingOnTheComputer(_ row: RowCase) async throws {
    let fixture = try SettingsPagesFixture(settings: Self.json(row.settings).fields)
    await open(fixture, row.page)
    #expect(await fixture.host.requests("server.updateSettings").isEmpty)
    try act(row.act, row.label, in: fixture)
    await fixture.settings.hostState.write?.value
    let sent = await fixture.host.requests("server.updateSettings").compactMap { $0["patch"] }
    #expect(try sent == [Self.json(row.patch)])
  }

  @Test func anotherAgentCanBeTheUsualOne() async throws {
    let fixture = try SettingsPagesFixture(changes: ["providers": Self.json("""
      [{"instanceId":"codex","driver":"codex","displayName":"Codex","installed":true,"enabled":true,"status":"ready","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
      {"instanceId":"claude","driver":"claudeAgent","displayName":"Claude","installed":true,"enabled":true,"status":"ready","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]
      """)])
    await fixture.open(.threads)
    try act(.pick("Claude · Claude Sonnet"), "Model", in: fixture)
    await fixture.settings.hostState.write?.value
    #expect(try await fixture.host.requests("server.updateSettings").last?["patch"] == Self.json(
      #"{"defaultModelSelection":{"instanceId":"claude","model":"claude-sonnet"}}"#))
  }

  @Test func theTerminalHistorySaves() async throws {
    let host = TerminalRowHost()
    let workspace = Workspace(host, Preferences(), Tabs(), live: false)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.appearanceTerminalHosts["current"] = .defaults
    settings.appearanceTerminalLoaded = true
    settings.select(.appearance)
    let choice = try #require(foxViews(settings).compactMap { $0 as? Choice }.first { $0.accessibilityLabel() == "Lines kept in a terminal" })
    choice.selectItem(at: 2)
    choice.change()
    for _ in 0..<100 where await host.writes.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await host.writes.map(\.terminalHistoryLines) == [25_000])
  }

  @Test func theRefreshAsksEachProvider() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    try fixture.press("Refresh provider status")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("server.refreshProviders").count == 1)
  }

  @Test func learningOpensFromTheAgentsPage() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    #expect(fixture.texts.contains("Learning"))
    try fixture.press("Open Learning")
    #expect(fixture.settings.page == .learning)
  }

  @Test func computerControlTurnsOnWithAQuestionOnThatComputer() async throws {
    let fixture = try SettingsPagesFixture(settings: ["enableComputerControl": .bool(false)])
    await fixture.open(.permissions)
    #expect(!fixture.texts.contains("Agents with their own computer use"))
    try act(.press, "Computer control", in: fixture)
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("computerControl.turnOn").count == 1)
    #expect(await fixture.host.requests("server.updateSettings").isEmpty)
  }

  @Test func computerControlSaysWhenNobodyAllowedItYet() async throws {
    let fixture = try SettingsPagesFixture(changes: ["computerControl.status":
      Self.json(#"{"platform":"darwin","availability":"ready","approved":false,"controller":null}"#)])
    await fixture.open(.permissions)
    #expect(fixture.texts.contains("Not on yet") && !fixture.texts.contains("Now"))
    try fixture.press("Ask in the desktop app computer control")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("computerControl.turnOn").count == 1)
  }

  @Test func computerControlShowsWhatIsControlledAndStopsIt() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.permissions)
    #expect(Set(["Now", "Fox is controlling Maps", "Check the trail map"]).isSubset(of: fixture.texts))
    #expect(!fixture.texts.contains("Not on yet"))
    try fixture.press("Stop computer control")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("computerControl.stop").count == 1)
  }

  @Test func theSecretsPageNamesEachAccountOrSaysThereIsNone() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.secrets)
    #expect(fixture.texts.contains("Trail team") && fixture.texts.contains("1Password"))
    #expect(!fixture.texts.contains("No secret providers configured."))
    let empty = try SettingsPagesFixture(settings: ["secretProviders": .object([:])])
    await empty.open(.secrets)
    #expect(empty.texts.contains("No secret providers configured."))
  }

  @Test func aSpeechModelSaysWhenItCanTranslate() async throws {
    let fixture = try SettingsPagesFixture(changes: ["voice.models": Self.json("""
      {"models":[{"id":"one","name":"Plain","state":"installed","size":1000,"downloaded":1000,"active":true,"supportsTranslation":false},
      {"id":"two","name":"Worldly","state":"installed","size":1000,"downloaded":1000,"active":false,"supportsTranslation":true}]}
      """)])
    await open(fixture, .voice)
    #expect(fixture.texts.filter { $0.contains("Translate") }.count == 1)
    try fixture.press("Use model Worldly")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("voice.models").contains { $0["action"] == .string("select") && $0["id"] == .string("two") })
  }

  #if !FOX_STORE
    @Test func snapshotRowsSave() async throws {
      let fixture = try SettingsPagesFixture()
      let workspace = fixture.workspace
      await fixture.open(.snapshots)
      let flash = try #require(fixture.views(SettingsSwitch.self).first { $0.accessibilityLabel() == "Flash captured window" })
      #expect(!flash.isEnabled)
      try act(.press, "Snapshots", in: fixture)
      #expect(workspace.p.snapShotEnabled == true)
      try act(.press, "Include app text in snapshots", in: fixture)
      #expect(workspace.p.snapShotIncludeAccessibility == true)
      try act(.pick("Click"), "Capture sound", in: fixture)
      #expect(workspace.p.snapShotSound == "click" && workspace.p.snapShotPlaySound == true)
      try act(.pick("Whoosh"), "Capture sound", in: fixture)
      #expect(workspace.p.snapShotSound == "soft-pop")
      try act(.pick("Off"), "Capture sound", in: fixture)
      #expect(workspace.p.snapShotPlaySound == false)
      try act(.press, "Flash captured window", in: fixture)
      #expect(workspace.p.snapShotFlash == false)
      try act(.press, "Animate snapshots", in: fixture)
      #expect(workspace.p.snapShotAnimations == false)
    }

    @Test func browserRowsSave() async throws {
      let fixture = try SettingsPagesFixture()
      let workspace = fixture.workspace
      await open(fixture, .browser)
      #expect(!fixture.views(SettingsField.self).contains { $0.accessibilityLabel() == "Custom search URL" })
      try act(.pick("150%"), "Default browser zoom", in: fixture)
      #expect(workspace.p.browserDefaultZoomFactor == 1.5)
      try act(.pick("Dark"), "Default browser appearance", in: fixture)
      #expect(workspace.p.browserDefaultAppearance == "dark")
      try act(.pick(BrowserSearchEngine.custom.title), "Search engine", in: fixture)
      let field = try #require(fixture.views(SettingsField.self).first { $0.accessibilityLabel() == "Custom search URL" })
      #expect(!field.accepts("https://find.example/") && !field.accepts("find %s"))
      try act(.type("https://find.example/?q=%s"), "Custom search URL", in: fixture)
      #expect(workspace.p.browserCustomSearchUrl == "https://find.example/?q=%s")
    }

    @Test func aboutSaysTheVersionAndOpensItsPages() async throws {
      let fixture = try SettingsPagesFixture()
      let folder = FileManager.default.temporaryDirectory
      let defaults = try #require(UserDefaults(suiteName: "FoxAboutTests"))
      defer { defaults.removePersistentDomain(forName: "FoxAboutTests") }
      let updater = Updater(current: try #require(FoxVersion("2.0.0-beta.6")), trust: UpdateTrust(running: folder), root: folder, defaults: defaults)
      fixture.workspace.updater = updater
      await fixture.open(.about)
      #expect(fixture.texts.contains("Version") && fixture.texts.contains(updater.text))
      try act(.pick("Beta"), "Update channel", in: fixture)
      #expect(updater.channel == .beta)
      try act(.pick("Stable"), "Update channel", in: fixture)
      #expect(updater.channel == .latest)
      try fixture.press("Open release notes")
      #expect(Outside.recorded.last == UpdateSource.releases)
      try fixture.press("View guide usage data")
      #expect(Outside.recorded.last?.lastPathComponent == "telemetry.md")
      try fixture.press("View licenses open source software")
      #expect(fixture.settings.page == .licenses)
    }
  #endif

  // MARK: Tools

  @Test func theServersOfFoxShowWithTheirAddressAndSwitch() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.tools)
    #expect(fixture.texts.contains("MCP servers") && fixture.texts.contains("https://docs.example/mcp"))
    try fixture.press("documentation")
    await fixture.settings.hostState.write?.value
    #expect(try await fixture.host.requests("server.updateSettings").last?["patch"] == Self.json(
      #"{"mcpServers":{"documentation":{"enabled":false,"transport":{"type":"http","url":"https://docs.example/mcp"}}}}"#))
  }

  @Test func aFoundServerSaysWhyItCannotBeAdded() async throws {
    let fixture = try SettingsPagesFixture(changes: ["tools.agentMcpServers": Self.json("""
      [{"name":"work-tracker","sources":[{"agent":"Claude"}],"transport":{"type":"http","url":"https://tracker.example/mcp"}},
      {"name":"documentation","sources":[{"agent":"Codex"}],"transport":{"type":"http","url":"https://docs.example/mcp"}},
      {"name":"old-feed","sources":[{"agent":"Codex"}],"unsupported":"sse"}]
      """)])
    await fixture.open(.tools)
    #expect(Set(["Found in your agents", "Already in Fox.", "Uses SSE, which Fox doesn't support."]).isSubset(of: fixture.texts))
    let adds = fixture.views(NSButton.self).compactMap { $0.accessibilityLabel() }.filter { $0.hasPrefix("Add ") && $0.hasSuffix(" to Fox") }
    #expect(adds == ["Add work-tracker to Fox"])
    try act(.pick("Codex"), "Show servers from", in: fixture)
    #expect(fixture.texts.contains("old-feed"))
    #expect(!fixture.views(NSButton.self).contains { $0.accessibilityLabel() == "Add work-tracker to Fox" })
    try act(.pick("All agents"), "Show servers from", in: fixture)
    try fixture.press("Add work-tracker to Fox")
    await fixture.settings.hostState.write?.value
    #expect(try await fixture.host.requests("server.updateSettings").last?["patch"] == Self.json(
      #"{"mcpServers":{"work-tracker":{"enabled":true,"transport":{"type":"http","url":"https://tracker.example/mcp"}}}}"#))
  }

  static let projectServers = """
    {"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp"}}},
    "projectSettingsOverrides":{"trail-map":{"mcpServers":{"map-tiles":{"enabled":true,"transport":{"type":"stdio","command":"tiles"}},
    "documentation":{"enabled":false}}}}}
    """
  private func toolsFixture(_ settings: String, failures: String = "[]", edits: Bool = true) throws -> SettingsPagesFixture {
    try SettingsPagesFixture(changes: [
      "environment": .object(["environmentId": .string("current"), "label": .string("Studio Mac"),
        "capabilities": .object(["projectMcpServerEdits": .bool(edits)])]),
      "providers": Self.json(#"[{"instanceId":"codex","driver":"codex","displayName":"Codex","enabled":true,"models":[],"mcpStartupFailures":"# + failures + "}]"),
    ], settings: Self.json(settings).fields)
  }

  @Test func aProjectShowsItsOwnServersAndSwitchesThem() async throws {
    let fixture = try toolsFixture(Self.projectServers)
    await fixture.open(.tools)
    #expect(fixture.texts.contains("MCP servers of trail-map") && fixture.texts.contains("map-tiles"))
    #expect(!fixture.texts.contains("MCP servers of field-notes"))
    #expect(fixture.texts.count { $0 == "documentation" } == 2, "Only switched in the project, so not a server of its own.")
    try fixture.press("map-tiles")
    await fixture.settings.hostState.write?.value
    #expect(try await fixture.host.requests("server.updateSettings").last?["patch"] == Self.json("""
      {"setProjectMcpServer":{"projectId":"trail-map","name":"map-tiles","server":{"enabled":false,"transport":{"type":"stdio","command":"tiles"}}}}
      """))
    let old = try toolsFixture(Self.projectServers, edits: false)
    await old.open(.tools)
    #expect(old.texts.contains("map-tiles") && !old.views(NSButton.self).contains { $0.accessibilityLabel() == "Remove map-tiles" })
  }

  @Test func aServerAtAnAddressIsSignedOutBeforeItGoes() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    for refused in [false, true] {
      let fixture = try toolsFixture(Self.projectServers.replacing(#""type":"stdio","command":"tiles""#, with: #""type":"http","url":"https://tiles.example/mcp""#))
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 700), styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = fixture.settings
      defer { window.close() }
      await fixture.open(.tools)
      if refused { await fixture.host.failNext("mcpGateway.signOut") }
      try fixture.press("Remove map-tiles")
      let content = try #require(window.attachedSheet?.contentView)
      try #require(foxViews(content).compactMap { $0 as? ActionButton }.first { $0.title == "Remove" }).performClick(nil)
      await fixture.settings.hostState.write?.value
      #expect(await fixture.host.requests("mcpGateway.signOut").first == ["server": .string("map-tiles"), "removingFrom": .string("trail-map")])
      let sent = await fixture.host.requests("server.updateSettings").compactMap { $0["patch"] }
      #expect(try sent == (refused ? [] : [Self.json(#"{"removeProjectMcpServer":{"projectId":"trail-map","name":"map-tiles"}}"#)]))
    }
  }

  @Test func aServerThatFailedToStartNeedsAttention() async throws {
    let fixture = try toolsFixture(Self.projectServers, failures: """
      [{"name":"documentation","canDisable":false,"definedBy":"settings","projectId":null,"signIn":{"threadId":"distance","providerThreadId":"p"}},
      {"name":"documentation","canDisable":false,"definedBy":"settings","projectId":"trail-map"},
      {"name":"map-tiles","canDisable":false,"definedBy":"project","projectId":"trail-map"},
      {"name":"work-tracker","canDisable":true,"definedBy":"agent","projectId":null}]
      """)
    await fixture.open(.tools)
    #expect(fixture.texts.contains("Needs attention") && fixture.texts.contains("Codex needs a sign-in"))
    #expect(fixture.texts.count { $0.hasPrefix("Failed to start in Codex") } == 2, "The server that the project turned off is left out.")
    try fixture.press("Turn off work-tracker")
    await fixture.settings.hostState.write?.value
    #expect(try await fixture.host.requests("server.updateSettings").last?["patch"] == Self.json(
      #"{"setAgentMcpServerOff":{"name":"work-tracker","off":true}}"#))
    try fixture.press("Open chat documentation")
    #expect(fixture.workspace.tabs.containing(.chat("distance")) != nil)
    let quiet = try toolsFixture(#"{"disabledAgentMcpServers":["work-tracker"]}"#,
      failures: #"[{"name":"work-tracker","canDisable":true,"definedBy":"agent","projectId":null}]"#)
    await quiet.open(.tools)
    #expect(!quiet.texts.contains("Needs attention"))
  }

  @Test func theFoxDBRowSaysWhoseMemoryItIs() async throws {
    func texts(_ status: String) async throws -> [String] {
      let fixture = try SettingsPagesFixture(changes: ["foxdb.status": Self.json(status)])
      await fixture.open(.tools)
      return fixture.texts
    }
    #expect(try await texts(#"{"fox":true,"foxd":true}"#).contains("Shared with the FoxDB on this computer"))
    #expect(try await texts(#"{"fox":true,"foxd":true,"selection":{"source":"bundled","store":"separate"}}"#).contains("Fox keeps its own memory"))
    for none in [#"{"fox":false,"foxd":false}"#, #"{"fox":true,"foxd":true,"selection":{"source":"none","store":"shared"}}"#] {
      #expect(try await !texts(none).contains("FoxDB"))
    }
  }

  // MARK: Diagnostics

  @Test func theLiveProcessesShowTheirUseAndRefresh() async throws {
    let fixture = try SettingsPagesFixture(changes: ["server.getProcessDiagnostics": Self.json("""
      {"serverPid":4821,"readAt":"2026-12-30T10:00:00Z","processCount":2,"totalRssBytes":314572800,"totalCpuPercent":12.5,"error":{"_tag":"None"},
      "processes":[{"pid":4900,"name":"codex","command":"codex app-server","cpuPercent":12,"rssBytes":209715200,"elapsed":"01:10"},
      {"pid":4901,"command":"/usr/bin/git status","cpuPercent":0.5,"rssBytes":104857600,"elapsed":"00:02"}]}
      """)])
    await fixture.open(.diagnostics)
    let shown = fixture.texts.joined(separator: "\n")
    for text in ["Live processes", "Programs started by Fox", "2 · 12.5% CPU, 300 MB memory", "Process number of Fox", "4821", "codex",
      "12.0% CPU, 200 MB memory", "git", "0.5% CPU, 100 MB memory"] { #expect(shown.contains(text), Comment(rawValue: text)) }
    #expect(!shown.contains("git status"), "Arguments can hold private words.")
    let before = await fixture.host.requests("server.getProcessDiagnostics").count
    try fixture.press("Refresh live processes")
    for _ in 0..<100 where await fixture.host.requests("server.getProcessDiagnostics").count == before { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await fixture.host.requests("server.getProcessDiagnostics").count > before)
  }

  @Test func theLiveProcessesSayWhatWentWrong() async throws {
    let fixture = try SettingsPagesFixture(changes: ["server.getProcessDiagnostics": Self.json("""
      {"serverPid":4821,"processCount":0,"totalRssBytes":0,"totalCpuPercent":0,"processes":[],"error":{"_tag":"Some","value":{"message":"The list was refused."}}}
      """)])
    await fixture.open(.diagnostics)
    #expect(fixture.texts.contains { $0.contains("The list was refused.") })
  }

  @Test func theLogsFolderOpensHereAndItsPathCopiesElsewhere() async throws {
    let logs: [String: JSONValue] = ["observability": .object(["logsDirectoryPath": .string("/sample/logs")])]
    let suite = "FoxLogsTests." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let here = try SettingsPagesFixture(changes: logs)
    let base = try #require(URL(string: "http://127.0.0.1:1"))
    let app = Application(server: here.host, live: false,
      destination: Destination(base: base, environmentID: "current", local: true), defaults: defaults)
    here.workspace.owner = app
    await here.open(.maintenance)
    #expect(here.texts.contains("/sample/logs"))
    try here.press("Open logs folder Fox")
    #expect(Outside.recorded.last?.path == "/sample/logs")

    SourceList.board = .withUniqueName()
    defer { SourceList.board = .general }
    let far = try SettingsPagesFixture(changes: logs)
    await far.open(.maintenance)
    #expect(!far.views(NSButton.self).contains { $0.accessibilityLabel() == "Open logs folder Fox" })
    try far.press("Copy path logs")
    #expect(SourceList.board.string(forType: .string) == "/sample/logs")
  }
}

private actor TerminalRowHost: FoxServer, AppearanceTerminalHost {
  private nonisolated let fixture = FixtureServer()
  private(set) var writes: [AppearanceTerminalSettings] = []
  func appearanceTerminalSettings() async throws -> AppearanceTerminalSettings { .defaults }
  func updateAppearanceTerminalSettings(_ patch: AppearanceTerminalSettings) async throws -> AppearanceTerminalSettings {
    writes.append(patch)
    return patch
  }
  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func send(_ command: FoxCommand) async throws { try await fixture.send(command) }
  func providers() async throws -> [Provider] { await fixture.providers() }
  func folders(_ path: String) async throws -> [ServerFolder] { await fixture.folders(path) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fixture.terminal(ref, size: size) }
}

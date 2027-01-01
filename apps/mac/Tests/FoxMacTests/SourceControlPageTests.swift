import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct SourceControlPageTests {
  @Test func scopedSourceControlCanSaveEveryPreferenceAndResetAnOverride() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    settings.layoutSubtreeIfNeeded()
    let ordered = ["Repositories", "Keep projects up to date", "Remove agent credits when merging", "Default merge method",
      "Version Control", "Git", "Source control providers", "GitHub", "Bitbucket", "Bitbucket Data Center",
      "Azure DevOps", "More services", "Issue trackers",
      "Linear", "Jira", "Commits & pull requests", "Commit and pull request writing", "Review guides (beta)", "Advanced"]
    let offsets = ordered.compactMap { rows.scrollOffset(for: $0) }
    #expect(offsets.count == ordered.count)
    #expect(offsets == offsets.sorted())
    let target = try #require(settings.projectTargets.first)
    let group = settings.sourceProjectGroup(target, fixture.shell.projects[0])
    let model: JSONValue = .object(["instanceId": .string("codex"), "model": .string("gpt-5.4")])
    let fields: [(String, JSONValue)] = [
      ("defaultAutoPull", .bool(true)), ("removeAgentCreditsOnMerge", .bool(true)),
      ("pullRequestMergeMethod", .string("merge")), ("pullRequestMergeMethod", .string("squash")),
      ("pullRequestMergeMethod", .string("rebase")), ("pullRequestMergeMethod", .null),
      ("sourceControlWritingStyle", .object(["mode": .string("conventional_commits")])),
      ("sourceControlWritingStyle", .object(["mode": .string("custom"), "customInstructions": .string("Write a short subject.")])),
      ("sourceControlWritingStyle", .object(["followChangeRequestTemplates": .bool(false)])),
      ("reviewGuideInstructions", .string("Review configuration first.")),
      ("reviewGuideModelSelection", model), ("sourceControlWriterModelSelection", model),
    ]
    for (key, value) in fields {
      let current = try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields
      let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      let scope = SourceControlScope(page: settings, rows: rows, targets: [target],
        configs: [target.id: .init(settings: current, managedPolicy: nil)], group: group)
      scope.save(key, value)
      await settings.sourceControl.mutation?.value
      await settings.hostTask?.value
      let changed = try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields
      let updated = ProjectSettingsValues.overrides("trail-map", in: changed)[key]
      if key == "sourceControlWritingStyle" {
        #expect(value.fields.allSatisfy { updated?.fields[$0.key] == $0.value })
      } else {
        #expect(updated == value)
      }
      #expect(ProjectSettingsValues.overrides("field-notes", in: changed).isEmpty)
    }
    let current = try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields
    let latestRows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let scope = SourceControlScope(page: settings, rows: latestRows, targets: [target],
      configs: [target.id: .init(settings: current, managedPolicy: nil)], group: group)
    #expect(scope.reason("reviewGuidesEnabled") == "This setting applies to the whole computer and cannot be overridden by a project.")
    let environmentScope = SourceControlScope(page: settings, rows: latestRows, targets: [target],
      configs: [target.id: .init(settings: current, managedPolicy: nil)], group: nil)
    environmentScope.save("reviewGuidesEnabled", .bool(true))
    await settings.sourceControl.mutation?.value
    await settings.hostTask?.value
    #expect(try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields["reviewGuidesEnabled"] == .bool(true))
    let currentRows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let currentScope = SourceControlScope(page: settings, rows: currentRows, targets: [target],
      configs: [target.id: .init(settings: current, managedPolicy: nil)], group: group)
    #expect(currentScope.hasOverride("pullRequestMergeMethod"))
    currentScope.save("pullRequestMergeMethod", nil)
    await settings.sourceControl.mutation?.value
    await settings.hostTask?.value
    let changed = try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields
    #expect(ProjectSettingsValues.overrides("trail-map", in: changed)["pullRequestMergeMethod"] == nil)
    #expect(ProjectSettingsValues.overrides("trail-map", in: changed)["defaultAutoPull"] == .bool(true))
  }

  @Test func connectedEnvironmentsReceiveScopedEditsWithoutChangingOfflineTargets() async throws {
    let local = try SourceSettingsFixture()
    let peer = try SourceSettingsFixture()
    let workspace = Workspace(local.host, Preferences(), Tabs(), live: false)
    workspace.update(local.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let first = try #require(settings.projectTargets.first)
    let second = ProjectSettingsState.Target(id: "field-notes", label: "field-notes", shell: peer.shell,
      host: peer.host, server: peer.host, permissions: ["settings:write"])
    let offline = ProjectSettingsState.Target(id: "offline", label: "Offline", shell: local.shell,
      host: nil, server: nil, permissions: [])
    let configs: [String: Settings.SourceConfig] = [
      first.id: .init(settings: ["defaultAutoPull": .bool(false)], managedPolicy: nil),
      second.id: .init(settings: ["defaultAutoPull": .bool(true)], managedPolicy: nil),
    ]
    settings.renderSourceControl(rows, targets: [first, second, offline], configurations: configs)
    #expect(rows.scrollOffset(for: "Some computers are disconnected") != nil)
    let scope = SourceControlScope(page: settings, rows: rows, targets: [first, second], configs: configs,
      group: "github.com/sample/trail-map")
    #expect(scope.values("defaultAutoPull", default: .bool(false)) == [.bool(false), .bool(true)])
    scope.save("defaultAutoPull", .bool(true))
    await settings.sourceControl.mutation?.value
    await settings.hostTask?.value
    for host in [local.host, peer.host] {
      let updates = await host.requests("server.updateSettings")
      #expect(updates.count == 1)
      #expect(updates.first?["patch"]?.fields["projectSettingsOverrides"]?.fields["trail-map"]?.fields["defaultAutoPull"] == .bool(true))
    }
  }

  @Test func sourceControlSeparatesScanErrorsFromDisconnectedAndManagedSettings() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = false
    let settings = Settings(workspace)
    settings.frame.size = NSSize(width: 1078, height: 758)
    settings.select(.sourceControl)
    settings.layoutSubtreeIfNeeded()
    let disconnected = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(disconnected.scrollOffset(for: "Computer disconnected") != nil)
    #expect(disconnected.scrollOffset(for: "Server") != nil)

    workspace.connected = true
    workspace.permissions = ["settings:write"]
    await fixture.host.failNext("server.discoverSourceControl")
    settings.select(.sourceControl)
    await settings.hostTask?.value
    settings.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.scrollOffset(for: "Could not scan the server") != nil)
    #expect(rows.scrollOffset(for: "Issue trackers") != nil)

    let target = try #require(settings.projectTargets.first)
    let policy = try JSONDecoder().decode(AppearanceTerminalPolicy.self,
      from: Data(#"{"organization":"Field Notes","lockedSettings":["defaultAutoPull"]}"#.utf8))
    let scope = SourceControlScope(page: settings, rows: rows, targets: [target],
      configs: [target.id: .init(settings: [:], managedPolicy: policy)], group: nil)
    #expect(scope.reason("defaultAutoPull") == "Managed by Field Notes.")
    scope.save("defaultAutoPull", .bool(true))
    #expect(await fixture.host.requests("server.updateSettings").isEmpty)
    #expect(scope.reason("removeAgentCreditsOnMerge") == nil)
  }
}

extension SourceControlPageTests {
  @Test func repositoryHostPickersUseSettingsFromTheirOwnEnvironment() async throws {
    let local = ProjectSettingsTestHost(settings: ["offeredSourceControlProviders": .object([
      "github": .bool(false), "gitlab": .bool(true), "forgejo": .bool(true),
    ])])
    let peer = ProjectSettingsTestHost(settings: ["offeredSourceControlProviders": .object([
      "bitbucket": .bool(true),
    ])])
    #expect(try await local.offeredSourceHosts().map { $0.kind } == ["forgejo", "gitlab"])
    #expect(try await peer.offeredSourceHosts().map { $0.kind } == ["bitbucket", "github"])
  }

  @Test func settingsSearchCentersItsTextAndClearsTheSearchIcon() throws {
    let field = LiteralSearchField(centersSearchText: true)
    field.frame = NSRect(x: 0, y: 0, width: 200, height: 28)
    let cell = try #require(field.cell as? NSSearchFieldCell)
    let text = cell.searchTextRect(forBounds: field.bounds)
    #expect(text.midY == field.bounds.midY)
    #expect(text.minX >= cell.searchButtonRect(forBounds: field.bounds).maxX + 6)
    cell.searchButtonCell = nil
    #expect(cell.searchTextRect(forBounds: field.bounds).minX == 10)
  }

  @Test func settingsSearchKeepsItsTextBesideTheIconWhileTyping() throws {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 260, height: 80), styleMask: .borderless,
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let field = LiteralSearchField(centersSearchText: true)
    field.placeholderString = "Search"
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.frame = NSRect(x: 14, y: 20, width: 193, height: 26)
    try #require(window.contentView).addSubview(field)
    let cell = try #require(field.cell as? NSSearchFieldCell)
    cell.cancelButtonCell = nil
    let icon = cell.searchButtonRect(forBounds: field.bounds)
    func check(_ step: String) throws {
      let editor = try #require(field.currentEditor() as? NSTextView)
      let container = editor.textContainerOrigin
      let start = editor.convert(NSPoint(x: container.x + (editor.textContainer?.lineFragmentPadding ?? 0), y: 0), to: field).x
      let area = editor.convert(editor.bounds, to: field)
      #expect(start >= icon.maxX + 4, "\(step): \(start) \(icon)")
      #expect(abs(area.midY - field.bounds.midY) <= 1.5, "\(step): \(area)")
    }
    window.makeFirstResponder(field)
    try check("focus")
    field.stringValue = "voice"
    try check("text")
    field.setFrameSize(NSSize(width: 170, height: 26))
    window.contentView?.layoutSubtreeIfNeeded()
    try check("resize")
    window.makeFirstResponder(nil)
    field.selectText(nil)
    try check("select")
  }

  @Test func deviceApprovalAndIssueBindingUseTheirServerOperations() async throws {
    let fixture = try SourceSettingsFixture()
    let signIn: [String: JSONValue] = ["provider": .string("github"), "host": .string("github.com")]
    try await fixture.host.waitForSourceSignIn(signIn, expiresAt: .now.addingTimeInterval(600))
    try await fixture.host.cancelSourceSignIn(signIn)
    #expect(await fixture.host.requests("sourceControl.signInWait") == [signIn])
    #expect(await fixture.host.requests("sourceControl.signInCancel") == [signIn])
    let binding = SourceControlSettingsValues.binding(project: "trail-map", tracker: "linear",
      account: "field-notes", existing: ["maps"], selected: ["maps", "trails"])
    try await fixture.host.bindSourceIssueProject(binding)
    #expect(await fixture.host.requests("issueTrackers.bindProject") == [binding])
  }

  @Test func removedCheckoutCannotTurnAProjectEditIntoAnEnvironmentWrite() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    let target = try #require(settings.projectTargets.first)
    let project = try #require(target.shell.projects.first)
    let group = settings.sourceProjectGroup(target, project)
    settings.sourceControl.project = group
    settings.sourceControl.checkout = target.id + ":removed"
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.scrollOffset(for: "Unavailable selection") != nil)
    let scope = SourceControlScope(page: settings, rows: rows, targets: [target],
      configs: [target.id: .init(settings: [:], managedPolicy: nil)], group: group)
    scope.save("defaultAutoPull", .bool(true))
    #expect(await fixture.host.requests("server.updateSettings").isEmpty)
    #expect(await fixture.host.requests("server.discoverSourceControl").isEmpty)
  }

  @Test func rescanAndOfferProviderUseTheSelectedEnvironment() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.frame.size = NSSize(width: 1078, height: 758)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    func control<T: NSControl>(_ view: NSView, named name: String, as type: T.Type) -> T? {
      if let control = view as? T, control.accessibilityLabel() == name { return control }
      return view.subviews.lazy.compactMap { control($0, named: name, as: type) }.first
    }
    let git = try #require(control(settings, named: "Git", as: SettingsSwitch.self))
    #expect(!git.isEnabled)
    let scan = try #require(control(settings, named: "Rescan the server", as: ActionButton.self))
    #expect(scan.isEnabled)
    scan.invoke()
    await settings.hostTask?.value
    #expect(await fixture.host.requests("server.discoverSourceControl").count == 2)
    let host = try #require(settings.projectTargets.first?.id)
    settings.toggleSourceDisclosure(host + ":more-services", rows: try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first))
    let offer = try #require(control(settings, named: "Offer GitLab", as: SettingsSwitch.self))
    #expect(offer.isEnabled && offer.state == .off)
    offer.state = .on
    offer.change?()
    await settings.sourceControl.mutation?.value
    await settings.hostTask?.value
    let updates = await fixture.host.requests("server.updateSettings")
    #expect(updates.last?["patch"] == .object(["offeredSourceControlProviders": .object(["gitlab": .bool(true)])]))
    #expect(control(settings, named: "Offer GitLab", as: SettingsSwitch.self)?.state == .on)
    let disclosure = try #require(control(settings, named: "Toggle GitHub details", as: ActionButton.self))
    disclosure.invoke()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.scrollOffset(for: "Token") != nil)
  }

  @Test func mixedWritingAndReviewValuesExposeControlsForAllSelectedEnvironments() async throws {
    let local = try SourceSettingsFixture()
    let peer = try SourceSettingsFixture()
    let workspace = Workspace(local.host, Preferences(), Tabs(), live: false)
    workspace.update(local.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let first = try #require(settings.projectTargets.first)
    let second = ProjectSettingsState.Target(id: "field-notes", label: "field-notes", shell: peer.shell,
      host: peer.host, server: peer.host, permissions: ["settings:write"])
    let configs: [String: Settings.SourceConfig] = [
      first.id: .init(settings: ["reviewGuidesEnabled": .bool(false)], managedPolicy: nil),
      second.id: .init(settings: ["reviewGuidesEnabled": .bool(true),
        "sourceControlWritingStyle": .object(["mode": .string("custom")])], managedPolicy: nil),
    ]
    settings.renderSourceControl(rows, targets: [first, second], configurations: configs)
    #expect(rows.scrollOffset(for: "Write custom instructions for all") != nil)
    #expect(rows.scrollOffset(for: "Review guide model") != nil)
    #expect(rows.scrollOffset(for: "Review guide instructions") != nil)
  }

  @Test func issueTrackerReportsWorkspaceLinkedProjectsAndRejectedCredentials() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let target = try #require(settings.projectTargets.first)
    let data = try JSONDecoder().decode(JSONValue.self, from: Data("""
      {"trackers":[
        {"tracker":"linear","displayName":"Linear","connected":true,"account":"field-notes","workspace":"trail-map","scopeNoun":"team"},
        {"tracker":"jira","displayName":"Jira","connected":true,"account":null,"detail":"The token expired."}
        ],"bindings":{"trail-map":{"tracker":"linear","scope":"maps"}}}
      """.utf8))
    settings.renderSourceControl(rows, targets: [target], issues: .success(data))
    func textFields(_ view: NSView) -> [String] {
      ((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.flatMap(textFields)
    }
    let visible = textFields(rows)
    #expect(visible.contains("trail-map"))
    #expect(visible.contains("Connected as field-notes. Linked projects: 1."))
    #expect(visible.contains("Credential rejected"))
    #expect(visible.contains("The token expired."))
  }
}

extension SourceControlPageTests {
  @Test func issueCredentialIsEditableInTheExpandedTrackerRow() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    let toggle = try #require(descendants(settings).compactMap { $0 as? ActionButton }
      .first { $0.accessibilityLabel() == "Toggle Linear details" })
    toggle.invoke()
    #expect(descendants(settings).contains { $0 is NSSecureTextField })
  }
}

extension SourceControlPageTests {
  @Test func jiraRejectionKeepsTheSiteEmailAndTokenForResubmission() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let target = try #require(settings.projectTargets.first)
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let data = try JSONDecoder().decode(JSONValue.self, from: Data("""
      {"trackers":[{"tracker":"jira","displayName":"Jira","connected":false,
      "credential":{"label":"API token","fields":[{"key":"site","label":"Site"},{"key":"email","label":"Email"}]}}]}
      """.utf8))
    settings.renderSourceControl(rows, targets: [target], issues: .success(data))
    func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    let expand = try #require(descendants(rows).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == "Toggle Jira details" })
    expand.invoke()
    let draft = try #require(settings.sourceControl.trackerDrafts[target.id + ":tracker:jira:"])
    draft.fields["site"]?.stringValue = "https://trail-map.example"
    draft.fields["email"]?.stringValue = "field-notes@example.com"
    draft.token.stringValue = "sample-token"
    let save = try #require(descendants(rows).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == "Save Jira API token" })
    draft.fields["site"]?.stringValue = ""
    save.invoke()
    #expect(draft.status.stringValue == "Enter this first: Site.")
    #expect(await fixture.host.requests("issueTrackers.connect").isEmpty)
    draft.fields["site"]?.stringValue = "https://trail-map.example"
    await fixture.host.failNext("issueTrackers.connect")
    save.invoke()
    await settings.sourceControl.mutation?.value
    #expect(draft.status.stringValue == "Write failed")
    #expect(draft.token.stringValue == "sample-token")
    #expect(draft.fields["site"]?.stringValue == "https://trail-map.example")
    #expect(draft.fields["email"]?.stringValue == "field-notes@example.com")
    save.invoke()
    await settings.sourceControl.mutation?.value
    let calls = await fixture.host.requests("issueTrackers.connect")
    #expect(calls.count == 2)
    #expect(calls.first == calls.last)
    #expect(calls.last?["fields"] == .object(["site": .string("https://trail-map.example"), "email": .string("field-notes@example.com")]))
  }

  @Test func issueTrackerFailureUsesTypedDetailAndIgnoresUnrelatedDefects() {
    let failure = Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"IssueTrackerConnectionError","detail":"Jira rejected the credential."}}]}}"#.utf8)
    let defect = Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":{"message":"Unrelated"}}]}}"#.utf8)
    #expect(issueTrackerFailureDetail(failure) == "Jira rejected the credential.")
    #expect(issueTrackerFailureDetail(defect) == nil)
    let unknown = Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"Unknown request tag: decisionEngine.status"}]}}"#.utf8)
    #expect(requestFailure(unknown) == .unknownRequest)
    #expect(requestFailure(defect) == .rejected("RPC"))
    #expect(requestFailure(failure) == .rejected("Jira rejected the credential."))
    for kind in ["ProjectCreateNewError", "OrchestrationDispatchCommandError"] {
      let refusal = Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"\#(kind)","message":"This folder does not exist."}}]}}"#.utf8)
      #expect(issueTrackerFailureDetail(refusal) == "This folder does not exist.")
    }
  }

  @Test func sourceAccountsExcludeEnvironmentTokensAndFindUnruledRepositories() {
    let entries: [[String: JSONValue]] = [
      ["authenticated": .bool(true), "account": .string("trail-map")],
      ["authenticated": .bool(true), "account": .string("field-notes"), "environmentVariable": .string("GH_TOKEN")],
      ["authenticated": .bool(false), "account": .string("field-notes")],
    ]
    #expect(SourceAccountRules.selectable(entries) == ["trail-map"])
    let repositories = ["github.com/sample/trail-map", "github.com/sample/field-notes", "other.example/sample/field-notes"]
    #expect(SourceAccountRules.candidates(repositories: repositories, host: "github.com", owners: false,
      rules: ["sample/trail-map": .string("trail-map")]) == ["sample/field-notes"])
    #expect(SourceAccountRules.candidates(repositories: repositories, host: "github.com", owners: true, rules: [:]) == ["sample"])
  }

  @Test func githubTokenReferenceFollowsHostAndValidatesTheSelectedSecret() throws {
    let style = Style(.init())
    let login = try #require(SourceHostLogin("github"))
    let reference: JSONValue = .object(["provider": .string("field-notes"), "reference": .string("op://trail-map/field-notes/token")])
    var saves: [(String, JSONValue)] = []
    var opened: [String] = []
    let editor = SourceHostTokenEditor(style: style, login: login, tokens: [login.domain: reference],
      secrets: ["field-notes": .object(["label": .string("Field Notes"), "kind": .string("one_password")])],
      instructions: "", summary: "", writable: true, check: nil, open: { opened.append($0) },
      save: { address, value, _, _ in saves.append((address, value)) })
    let secret = try #require(editor.subviews.compactMap { $0 as? SourceSecretEditor }.first)
    #expect(secret.value == reference)
    editor.host.stringValue = " GITHUB.TRAIL-MAP.EXAMPLE "
    editor.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: editor.host))
    #expect(secret.value == nil)
    let buttons = editor.subviews.compactMap { $0 as? ActionButton }
    try #require(buttons.first { $0.title == "Create a token" }).invoke()
    #expect(opened == ["github.trail-map.example"])
    let picker = try #require(secret.subviews.compactMap { $0 as? Choice }.first)
    picker.selectItem(at: 1)
    _ = picker.sendAction(picker.action, to: picker.target)
    secret.reference.stringValue = "not-a-reference"
    secret.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: secret.reference))
    #expect(secret.value == nil)
    #expect(secret.feedback.stringValue == "Use a 1Password reference like op://vault/item/field.")
    secret.reference.stringValue = "op://field-notes/trail-map/token"
    secret.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: secret.reference))
    try #require(buttons.first { $0.title == "Save" }).invoke()
    #expect(saves.first?.0 == "github.trail-map.example")
    #expect(saves.first?.1 == .object(["provider": .string("field-notes"), "reference": .string("op://field-notes/trail-map/token")]))
  }
}

extension SourceControlPageTests {
  @Test func dedicatedModelsOfferPartialAvailabilityAndWriteOnlyToEligibleHosts() async throws {
    let local = try SourceSettingsFixture()
    let peer = try SourceSettingsFixture()
    let workspace = Workspace(local.host, Preferences(), Tabs(), live: false)
    workspace.update(local.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let first = try #require(settings.projectTargets.first)
    let second = ProjectSettingsState.Target(id: "field-notes", label: "field-notes", shell: peer.shell,
      host: peer.host, server: peer.host, permissions: ["settings:write"])
    let codex: JSONValue = .object(["instanceId": .string("codex"), "model": .string("gpt-5.4")])
    let claude: JSONValue = .object(["instanceId": .string("claude"), "model": .string("claude-sonnet")])
    let keys = ["sourceControlWriterModelSelection", "reviewGuideModelSelection"]
    let localSettings = Dictionary(uniqueKeysWithValues: keys.map { ($0, codex) } + [("reviewGuidesEnabled", .bool(true))])
    let peerSettings = Dictionary(uniqueKeysWithValues: keys.map { ($0, claude) } + [("reviewGuidesEnabled", .bool(true))])
    let collision = try JSONDecoder().decode(Provider.self, from: Data("""
      {"instanceId":"claude","driver":"codex","displayName":"Codex","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}
      """.utf8))

    func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    for (key, label) in zip(keys, ["Source control writer model", "Review guide model"]) {
      let currentRows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
      settings.sourceControl.advanced = true
      settings.renderSourceControl(currentRows, targets: [first, second], configurations: [
        first.id: .init(settings: localSettings, managedPolicy: nil, providers: local.providers.filter { $0.instanceId == "codex" } + [collision]),
        second.id: .init(settings: peerSettings, managedPolicy: nil, providers: peer.providers.filter { $0.instanceId == "claude" }),
      ])
      let picker = try #require(descendants(currentRows).compactMap { $0 as? SourceSettingsChoice }.first { $0.accessibilityLabel() == label })
      #expect(picker.itemTitles.contains { $0.contains("Codex") })
      let choice = try #require(picker.itemTitles.first { $0.hasPrefix("Claude ·") })
      picker.choose?(choice)
      await settings.sourceControl.mutation?.value
      await settings.hostTask?.value
      #expect(await local.host.requests("server.updateSettings").isEmpty)
      #expect(await peer.host.requests("server.updateSettings").last?["patch"]?.fields[key] == claude)
    }
  }

  @Test func clearingProjectOverridesLeavesTheEnvironmentAndOtherWritingFieldsIntact() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let target = try #require(settings.projectTargets.first)
    let style: JSONValue = .object(["mode": .string("custom"), "customInstructions": .string("Use short subjects."),
      "followChangeRequestTemplates": .bool(false)])
    _ = try await fixture.host.projectSettingsRequest("server.updateSettings", ["patch": .object([
      "sourceControlWritingStyle": .object(["followChangeRequestTemplates": .bool(true)]),
      "projectSettingsOverrides": .object(["trail-map": .object(["sourceControlWritingStyle": style])]),
    ])])
    let config = try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields
    let scope = SourceControlScope(page: settings, rows: rows, targets: [target],
      configs: [target.id: .init(settings: config, managedPolicy: nil)], group: nil)
    scope.save("sourceControlWritingStyle", nil, inheritFields: ["followChangeRequestTemplates"], clearing: [target.id: ["trail-map"]])
    await settings.sourceControl.mutation?.value
    await settings.hostTask?.value
    let saved = try await fixture.host.projectSettingsRequest("server.getSettings", [:]).fields
    let writing = ProjectSettingsValues.overrides("trail-map", in: saved)["sourceControlWritingStyle"]?.fields
    #expect(writing?["followChangeRequestTemplates"] == .bool(true))
    #expect(writing?["mode"] == .string("custom"))
    #expect(writing?["customInstructions"] == .string("Use short subjects."))
    #expect(saved["sourceControlWritingStyle"]?.fields["followChangeRequestTemplates"] == .bool(true))
  }
}

extension SourceControlPageTests {
  @Test func repositoryAccountRowsAreOnePerHostAndCanRevealTheLogins() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.select(.sourceControl)
    await settings.hostTask?.value
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let first = try #require(settings.projectTargets.first)
    let group = settings.sourceProjectGroup(first, fixture.shell.projects[0])
    let duplicateCheckout = try JSONDecoder().decode(ShellState.self, from: Data("""
      {"projects":[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map","repositoryKey":"github.com/sample/trail-map"},
      {"id":"field-notes","name":"field-notes","path":"/sample/field-notes","repositoryKey":"github.com/sample/trail-map"}],
      "chats":[],"groups":[],"stale":false}
      """.utf8))
    let second = ProjectSettingsState.Target(id: "field-notes", label: "field-notes", shell: duplicateCheckout,
      host: fixture.host, server: fixture.host, permissions: ["settings:write"])
    let discovery = try JSONDecoder().decode(JSONValue.self, from: Data("""
      {"sourceControlProviders":[{"kind":"github","label":"GitHub","auth":{"accounts":[
      {"account":"trail-map","authenticated":true,"active":true,"host":"github.com"},
      {"account":"field-notes","authenticated":true,"host":"github.com"}]}}]}
      """.utf8))
    settings.sourceControl.project = group
    settings.renderSourceControl(rows, targets: [first, second], configurations: [
      first.id: .init(settings: [:], managedPolicy: nil), second.id: .init(settings: [:], managedPolicy: nil),
    ], discovery: .success(discovery), repositoryDiscovery: [second.id: discovery])
    func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    func pickers() -> [SourceSettingsChoice] {
      descendants(rows).compactMap { $0 as? SourceSettingsChoice }.filter { $0.accessibilityLabel() == "GitHub account" }
    }
    #expect(pickers().count == 2)
    #expect(pickers().allSatisfy { $0.itemTitles.contains("Account 2") })
    let reveal = try #require(descendants(rows).compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Reveal GitHub accounts sample/trail-map"
    })
    reveal.invoke()
    #expect(pickers().filter { $0.itemTitles.contains("field-notes") }.count == 1)
  }

  @Test func sourceDiscoveryRefreshesWhenTheSettingsWindowReturns() async throws {
    let fixture = try SourceSettingsFixture()
    let workspace = Workspace(fixture.host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    let window = VisibleSourceTestWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 760),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.contentView = settings
    settings.select(.sourceControl)
    await settings.hostTask?.value
    NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
    await settings.hostTask?.value
    #expect(await fixture.host.requests("server.discoverSourceControl").count == 2)
  }
}

private final class VisibleSourceTestWindow: NSWindow {
  override var isVisible: Bool { true }
}

extension SourceControlPageTests {
  @Test func independentWriterModelsLoadFromTheConfiguredEnvironment() async throws {
    let fixture = try SourceSettingsFixture()
    let generator: JSONValue = .object(["enabled": .bool(true), "kind": .string("openaiCompatible"),
      "label": .string("Field Notes"), "baseUrl": .string("https://models.example")])
    let host = ProjectSettingsTestHost(settings: ["textGenerators": .object(["field-notes": generator])],
      configuration: ["server.discoverSourceControl": .object([:]),
        "server.listTextGeneratorModels": .object(["models": .array([
          .object(["id": .string("trail-map"), "name": .string("Trail Map")]),
        ])])])
    let workspace = Workspace(host, Preferences(), Tabs(), live: false)
    workspace.update(fixture.shell)
    workspace.connected = true
    workspace.permissions = ["settings:write"]
    let settings = Settings(workspace)
    settings.sourceControl.advanced = true
    settings.select(.sourceControl)
    await settings.hostTask?.value
    #expect(await host.requests("server.listTextGeneratorModels") == [["id": .string("field-notes")]])
    func descendants(_ view: NSView) -> [NSView] { view.subviews + view.subviews.flatMap(descendants) }
    let toggle = try #require(descendants(settings).compactMap { $0 as? SettingsSwitch }.first {
      $0.accessibilityLabel() == "Use a separate source control writer model"
    })
    #expect(toggle.isEnabled)
    toggle.state = .on
    toggle.change?()
    await settings.sourceControl.mutation?.value
    await settings.hostTask?.value
    #expect(await host.requests("server.updateSettings").last?["patch"]?.fields["sourceControlWriterModelSelection"]
      == .object(["instanceId": .string("field-notes"), "model": .string("trail-map")]))
  }
}

@Test func projectFolderFailureUsesTheServerPathWhenItHasOne() {
  let failure = Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"ProjectCreateNewError","reason":"failed","folderFailure":"disk-full","message":"The disk is full.","folder":"/sample/real/Plans"}}]}}"#.utf8)
  let reason = requestFailure(failure)
  let shown = ProjectFolder.message(for: reason, path: "/sample/link/Plans", computer: "This Mac", translate: { $0 })
  #expect(shown == "There’s no room for /sample/real/Plans on This Mac.")
}

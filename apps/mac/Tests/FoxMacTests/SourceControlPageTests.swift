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
    #expect(settings.fallback == nil)
    settings.layoutSubtreeIfNeeded()
    let ordered = ["Repositories", "Automatically pull", "Remove agent credits when merging", "Default merge method",
      "Version Control", "Git", "Jujutsu", "Source control providers", "GitHub", "Cursor Origin", "GitLab", "GitCafe",
      "TanStack Source", "Forgejo / Gitea", "Bitbucket", "Bitbucket Data Center", "Azure DevOps", "Issue trackers",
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
    #expect(scope.reason("reviewGuidesEnabled") == "This setting is environment-wide and cannot be overridden by a project.")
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
    #expect(rows.scrollOffset(for: "Some environments are disconnected") != nil)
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
    #expect(disconnected.scrollOffset(for: "Environment disconnected") != nil)
    #expect(disconnected.scrollOffset(for: "Server environment") != nil)

    workspace.connected = true
    workspace.permissions = ["settings:write"]
    await fixture.host.failNext("server.discoverSourceControl")
    settings.select(.sourceControl)
    await settings.hostTask?.value
    settings.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(rows.scrollOffset(for: "Could not scan the server environment") != nil)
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
    let field = SettingsSearchField(frame: NSRect(x: 0, y: 0, width: 200, height: 28))
    let cell = try #require(field.cell as? NSSearchFieldCell)
    let text = cell.searchTextRect(forBounds: field.bounds)
    #expect(text.midY == field.bounds.midY)
    #expect(text.minX >= cell.searchButtonRect(forBounds: field.bounds).maxX + 6)
    cell.searchButtonCell = nil
    #expect(cell.searchTextRect(forBounds: field.bounds).minX == 10)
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
    let scan = try #require(control(settings, named: "Rescan server environment", as: ActionButton.self))
    #expect(scan.isEnabled)
    scan.invoke()
    await settings.hostTask?.value
    #expect(await fixture.host.requests("server.discoverSourceControl").count == 2)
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
    #expect(visible.contains("Connected as field-notes · 1 project linked"))
    #expect(visible.contains("Credential rejected"))
    #expect(visible.contains("The token expired."))
  }
}

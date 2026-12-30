import AppKit
import Foundation
import Testing

@testable import FoxKit
@testable import FoxMac

struct ProjectSettingsTests {
  @Test func projectSettingsPatchPreservesOtherValuesAndInheritsOnReset() throws {
    let settings: [String: JSONValue] = [
      "defaultThreadEnvMode": .string("local"),
      "projectSettingsOverrides": .object([
        "trail-map": .object(["defaultThreadEnvMode": .string("worktree"), "defaultAutoPull": .bool(true)]),
        "field-notes": .object(["defaultThreadEnvMode": .string("worktree")]),
      ]),
    ]
    #expect(ProjectSettingsValues.effective("defaultThreadEnvMode", project: "trail-map", in: settings) == .string("worktree"))
    #expect(ProjectSettingsValues.patch("defaultThreadEnvMode", value: nil, project: "trail-map", in: settings) == [
      "projectSettingsOverrides": .object(["trail-map": .object(["defaultAutoPull": .bool(true)])]),
    ])
    #expect(ProjectSettingsValues.patch("defaultThreadEnvMode", value: nil, project: "field-notes", in: settings) == [
      "projectSettingsOverrides": .object(["field-notes": .null]),
    ])
    #expect(ProjectSettingsValues.patch("defaultProjectScripts", value: .array([]), project: nil, in: settings) == [
      "defaultProjectScripts": .array([]),
    ])
  }

  @Test func projectMutationsPreserveExplicitNullsAndConfirmedChats() throws {
    let reset = ProjectSettingsValues.command("project.update", project: "trail-map", fields: [
      "projectIcon": .null, "faviconPath": .null,
    ])
    #expect(reset["projectIcon"] == .null)
    #expect(reset["faviconPath"] == .null)
    let removal = ProjectSettingsValues.removal(project: "trail-map", chats: ["distance"], sequence: 42)
    #expect(removal["force"] == .bool(true))
    #expect(removal["snapshotSequence"] == .number(42))
    #expect(removal["expectedThreadIds"] == .array([.string("distance")]))
  }

  @Test func groupingUsesRepositoryIdentityAndKeepsSeparateCheckoutsDistinct() throws {
    let project = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"trail-map","name":"trail-map","path":"/sample/trail-map","repositoryKey":"example/trail-map"}"#.utf8))
    #expect(ProjectSettingsValues.group(project, environment: "studio", rule: nil) == "example/trail-map")
    #expect(ProjectSettingsValues.group(project, environment: "studio", rule: "separate") !=
      ProjectSettingsValues.group(project, environment: "laptop", rule: "separate"))
    let clones = try JSONDecoder().decode([Project].self, from: Data(
      #"[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map/docs","repositoryKey":"example/trail-map","repositoryRootPath":"/sample/trail-map"},{"id":"field-notes","name":"field-notes","path":"/other/trail-map/docs","repositoryKey":"example/trail-map","repositoryRootPath":"/other/trail-map"}]"#.utf8))
    #expect(clones.map { ProjectSettingsValues.group($0, environment: $0.id, rule: "repository_path") }
      == ["example/trail-map::docs", "example/trail-map::docs"])
  }

  @MainActor @Test func projectNameCanBeEditedAndSavesOnCommit() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let field = try #require(control(ProjectNameField.self, "Project name", in: settings))
    #expect(field.isEditable)
    #expect(field.isSelectable)
    field.stringValue = "field-notes"
    field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: field))
    await settings.projectSettings.operation?.value
    #expect(await host.requests("dispatch").last?["title"] == .string("field-notes"))
  }

  @MainActor @Test func workspaceRowUsesTheSameFileDefaultAsNewChat() async throws {
    let host = ProjectSettingsTestHost(configuration: [
      "file": .string(#"{"defaultThreadEnvMode":"worktree"}"#),
    ])
    let settings = try page(host)
    settings.workspace.permissions.insert("filesystem:read")
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    #expect(settings.workspace.newProjectChatDefaults(settings.workspace.shell.projects[0]).worktree)
    #expect(control(Choice.self, "Default workspace", in: settings)?.titleOfSelectedItem == "New worktree")
  }

  @MainActor @Test func detailSavesAndResetsWorkspaceAndArchivesThroughTheHost() async throws {
    let host = ProjectSettingsTestHost(settings: ["defaultThreadEnvMode": .string("local")])
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let workspace = try #require(control(Choice.self, "Default workspace", in: settings))
    #expect(workspace.titleOfSelectedItem == "Current checkout")
    workspace.selectItem(withTitle: "New worktree")
    workspace.change()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("server.updateSettings").last == [
      "patch": .object(["projectSettingsOverrides": .object([
        "trail-map": .object(["defaultThreadEnvMode": .string("worktree")]),
      ])]),
    ])
    #expect(settings.workspace.newProjectChatDefaults(settings.workspace.shell.projects[0]).worktree)
    let archive = try #require(control(ActionButton.self, "Archive", in: settings))
    archive.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("dispatch").last?["archived"] == .bool(true))
    let icon = try #require(control(ActionButton.self, "Reset project icon to default", in: settings))
    icon.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("dispatch").last?["projectIcon"] == .null)
    #expect(await host.requests("dispatch").last?["faviconPath"] == .null)
  }

  @MainActor @Test func permissionManagedAndDisconnectedStatesLockWrites() async throws {
    let host = ProjectSettingsTestHost(configuration: ["managedPolicy": .object([
      "organization": .string("Trail team"), "lockedSettings": .array([.string("defaultThreadEnvMode")]),
    ])])
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    #expect(control(Choice.self, "Default workspace", in: settings)?.isEnabled == false)
    #expect(control(ActionButton.self, "Archive", in: settings)?.isEnabled == true)
    settings.workspace.permissions = []
    settings.redrawProjectSettings()
    #expect(control(ActionButton.self, "Archive", in: settings) == nil)
    settings.workspace.connected = false
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    #expect(settings.projectSettings.failures["current"] == "Disconnected")
    #expect(control(Choice.self, "Default workspace", in: settings)?.isEnabled == false)
    #expect(await host.requests("server.updateSettings").isEmpty)
  }

  @Test func importsOnlyTheSelectedChatGPTBranchAndReadsClaudeMessages() throws {
    let chats = try ProjectWebImport.chats(Data("""
      [{"id":"distance","title":"trail-map","current_node":"last","mapping":{
        "other":{"message":{"author":{"role":"assistant"},"content":{"parts":["Old answer"]}}},
        "start":{"message":{"author":{"role":"user"},"content":{"parts":["Find the distance"]}}},
        "last":{"parent":"start","message":{"author":{"role":"assistant"},"content":{"parts":["Distance is 5"]}}}
      }},{"uuid":"notes","name":"field-notes","chat_messages":[{"sender":"human","text":"Summarize"}]}]
      """.utf8))
    #expect(chats.map { $0.fields["source"] } == [.string("chatgpt"), .string("claude")])
    #expect(chats.first?.fields["messages"]?.elements.compactMap { $0.fields["text"]?.string } ==
      ["Find the distance", "Distance is 5"])
  }

  @Test func emptyActionOverridesAndLegacyValuesSurviveRoundTrips() throws {
    let project = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"trail-map","name":"trail-map","path":"/sample/trail-map","scripts":[{"id":"test","name":"Run tests","command":"test","icon":"test","runOnWorktreeCreate":false}]}"#.utf8))
    let environment: [JSONValue] = [.object(["id": .string("check")])]
    let defaults: [String: JSONValue] = ["defaultProjectScripts": .array(environment)]
    #expect(ProjectSettingsValues.scripts(for: project, in: defaults).first?.fields["id"] == .string("test"))
    var folded = defaults
    folded["projectSettingsFolded"] = .bool(true)
    #expect(ProjectSettingsValues.scripts(for: project, in: folded) == environment)
    folded["projectSettingsOverrides"] = .object(["trail-map": .object(["defaultProjectScripts": .array([])])])
    #expect(ProjectSettingsValues.scripts(for: project, in: folded).isEmpty)
  }

  @MainActor @Test func modelAndWorktreeDefaultsApplyToNewChatAndAreScoped() throws {
    let settings = try page(ProjectSettingsTestHost())
    let workspace = settings.workspace
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","displayName":"Codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},{"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","models":[{"slug":"claude-sonnet","name":"Claude Sonnet"}]}]"#.utf8))
    let claude = FoxModel(instanceId: "claude", model: "claude-sonnet", options: [.init("effort", .choice("high"))])
    workspace.projectDefaults = [
      "defaultThreadEnvMode": .string("local"),
      "projectSettingsOverrides": .object([
        "trail-map": .object([
          "defaultThreadEnvMode": .string("worktree"),
          "defaultModelSelection": try JSONValue.encoded(claude),
        ]),
      ]),
    ]
    workspace.newChat("trail-map")
    #expect(workspace.focused?.draft.selection == claude)
    #expect(workspace.focused?.draft.newChat?.worktree == true)
    workspace.newChat("field-notes")
    #expect(workspace.focused?.draft.newChat?.worktree == false)
  }

  @MainActor @Test func knownPairedProjectRemainsSelectableWhenItsEnvironmentDisconnects() async throws {
    let host = ProjectSettingsTestHost()
    let app = Application(server: host, live: false)
    let local = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"trail-map","name":"trail-map","path":"/sample/trail-map"}"#.utf8))
    let remote = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"field-notes","name":"field-notes","path":"/sample/field-notes"}"#.utf8))
    let paired = Destination(base: URL(string: "https://laptop.example")!, environmentID: "laptop", local: false)
    app.pairedEnvironments = [paired]
    app.workspace.shell = ShellState(projects: [local])
    app.workspace.pairedProjectShells["laptop"] = (paired, ShellState(projects: [remote]))
    app.workspace.permissions = ["settings:write", "orchestration:operate"]
    let settings = Settings(app.workspace)
    settings.select(.projects)
    let project = try #require(control(Choice.self, "Project", in: settings))
    #expect(project.itemTitles == ["All projects", "field-notes", "trail-map"])
    let environment = try #require(control(Choice.self, "Environment", in: settings))
    environment.selectItem(withTitle: "laptop.example")
    environment.change()
    #expect(control(Choice.self, "Project", in: settings)?.itemTitles == ["All projects", "field-notes"])
    settings.selectProjectSettings("field-notes")
    settings.select(.projects)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    #expect(settings.projectSettings.failures["laptop"] == "Disconnected")
    #expect(control(Choice.self, "Default workspace", in: settings)?.isEnabled == false)
  }

  @MainActor @Test func scopedModelSkipsUnavailableHostAndPreservesExistingTraits() async throws {
    let chosen = FoxModel(instanceId: "codex", model: "gpt-5.4", options: [.init("reasoningEffort", .choice("high"))])
    let first = ProjectSettingsTestHost(settings: ["defaultModelSelection": try .encoded(chosen)])
    let second = ProjectSettingsTestHost()
    let settings = try page(first)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let local = try #require(settings.projectTargets.first)
    let remote = ProjectSettingsState.Target(id: "laptop", label: "Field laptop", shell: local.shell,
      host: second, server: second, permissions: local.permissions)
    let project = try #require(local.shell.projects.first)
    settings.projectSettings.providers["current"] = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","displayName":"Codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]"#.utf8))
    settings.projectSettings.providers["laptop"] = []
    let targets: [Settings.ProjectSettingTarget] = [(local, project), (remote, project)]
    settings.saveProjectModel(chosen, driver: "codex", targets: targets)
    await settings.projectSettings.operation?.value
    func savedModel() async -> FoxModel? {
      await first.requests("server.updateSettings").last?["patch"]?.fields["projectSettingsOverrides"]?
        .fields[project.id]?.fields["defaultModelSelection"]?.decode(FoxModel.self)
    }
    #expect(await savedModel() == chosen)
    #expect(await second.requests("server.updateSettings").isEmpty)
    #expect(settings.projectSettings.warning?.contains("Field laptop") == true)
    settings.saveProjectModel(chosen, driver: "codex", targets: targets, option: .init("fast", .toggle(true)))
    await settings.projectSettings.operation?.value
    #expect(await savedModel()?.options == [.init("reasoningEffort", .choice("high")), .init("fast", .toggle(true))])
  }

  @MainActor @Test(arguments: [false, true])
  func importSavesDeclaredActionAndDeletionOnlyRemovesUnusedBinding(retained: Bool) async throws {
    let action: JSONValue = .object(["id": .string("check-route"), "name": .string("Check route"), "command": .string("swift test")])
    let configuration = try JSONDecoder().decode(JSONValue.self, from: Data(
      #"{"keybindings":[{"command":"script.check-route.run","shortcut":{"key":"r","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}}]}"#.utf8))
    var projectOverrides: [String: JSONValue] = ["trail-map": .object(["defaultProjectScripts": .array([action])])]
    if retained { projectOverrides["field-notes"] = .object(["defaultProjectScripts": .array([action])]) }
    let host = ProjectSettingsTestHost(settings: ["projectSettingsOverrides": .object(projectOverrides)],
      configuration: configuration.fields)
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let local = try #require(settings.projectTargets.first)
    let project = try #require(local.shell.projects.first)
    let targets: [Settings.ProjectSettingTarget] = [(local, project)]
    settings.deleteProjectAction("check-route", targets: targets)
    await settings.projectSettings.operation?.value
    let removed = await host.requests("server.removeKeybinding")
    #expect(removed.map { $0["command"] } == (retained ? [] : [.string("script.check-route.run")]))
    let file: JSONValue = .object([
      "name": .string("Check route"), "command": .string("swift test"), "icon": .string("test"),
      "runOnWorktreeCreate": .bool(true), "async": .bool(false), "runOnSettle": .bool(true),
    ])
    settings.importProjectAction(file, targets: targets)
    await settings.projectSettings.operation?.value
    let imported = await host.requests("server.updateSettings").last?["patch"]?.fields["projectSettingsOverrides"]?
      .fields[project.id]?.fields["defaultProjectScripts"]?.elements.first?.fields
    #expect(imported?["name"] == file.fields["name"])
    #expect(imported?["command"] == file.fields["command"])
    #expect(imported?["icon"] == file.fields["icon"])
    #expect(imported?["async"] == .bool(false))
    #expect(imported?["runOnSettle"] == .bool(true))
    #expect(imported?["id"] == .string(retained ? "check-route-2" : "check-route"))
  }

  @MainActor @Test func removingCheckoutRehomesEveryUnsentDraftAndKeepsAttachments() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    let workspace = settings.workspace
    let survivor = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"field-notes","name":"field-notes","path":"/sample/field-notes"}"#.utf8))
    workspace.shell.projects.append(survivor)
    let environment = try #require(settings.projectTargets.first)
    let removed = try #require(environment.shell.projects.first)
    let members = [removed, survivor].map { ProjectSettingsState.Member(environment: environment, project: $0) }
    for id in ["ordinary", "group"] {
      let draft = Draft(workspace.p)
      draft.newChat = .init(projectID: removed.id, folder: removed.path, permission: "full-access", branch: "main")
      draft.text = "Check the route"
      draft.files = [.init(name: "field-notes.txt", text: "North ridge")]
      workspace.drafts[id] = draft
    }
    var saved = SavedWorkspace(workspace)
    saved.tabs.open("ordinary")
    saved.tabs.open("group")
    var moved = try #require(saved.drafts["ordinary"])
    moved.moveToProject(survivor)
    #expect(moved.newChat?.projectID == survivor.id)
    #expect(moved.files.first?.text == "North ridge")
    saved.removeMovedProjectDrafts(["ordinary"])
    #expect(saved.drafts["ordinary"] == nil && saved.tabs.containing(.chat("ordinary")) == nil)
    #expect(saved.drafts["group"] != nil && saved.tabs.containing(.chat("group")) != nil)
    try await settings.removeProjectCheckouts([(members[0], ["distance"])], all: members)
    #expect(await host.requests("dispatch").last?["projectId"] == .string(removed.id))
    for id in ["ordinary", "group"] {
      let draft = try #require(workspace.drafts[id])
      #expect(draft.newChat?.projectID == survivor.id)
      #expect(draft.newChat?.folder == nil)
      #expect(draft.newChat?.branch == nil)
      #expect(draft.text == "Check the route")
      #expect(draft.files.first?.text == "North ridge")
    }
  }

  @MainActor @Test func scratchResetRestoresBuiltInIconAndChooserRendersCustomMark() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    let scratch = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"scratch","name":"No project","path":"/sample/scratch","projectIcon":{"kind":"emoji","emoji":"🦊"}}"#.utf8))
    settings.workspace.shell.projects.append(scratch)
    settings.selectProjectSettings(scratch.id)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let mark = ProjectSettingsMark(scratch, scratch: true, style: settings.workspace.s, size: 24)
    #expect(mark.subviews.compactMap { $0 as? NSTextField }.first?.stringValue == "🦊")
    for symbol in ["folder-plus", "message-square-dashed", "compass"] {
      #expect(ProjectLucideArtwork.image(symbol) != nil)
    }
    let picker = ProjectIconChooser(scratch, style: settings.workspace.s)
    #expect(picker.value == scratch.projectIcon)
    let reset = try #require(control(ActionButton.self, "Reset project icon to default", in: settings))
    reset.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("dispatch").last?["projectIcon"] == ProjectSettingsValues.scratchIcon)
  }

  @MainActor @Test func folderBrowserUsesHostListingsAndDiagnosticsUseMatchingChat() async throws {
    let response: JSONValue = .object(["parentPath": .string("/sample"), "entries": .array([
      .object(["name": .string("field-notes"), "fullPath": .string("/sample/field-notes")]),
    ])])
    let host = ProjectSettingsTestHost(configuration: ["browse": response])
    let settings = try page(host)
    let environment = try #require(settings.projectTargets.first)
    let project = try #require(environment.shell.projects.first)
    let base = try #require(Settings.projectFolderParent(project.path))
    let (parent, entries) = try await Settings.browseProjectFolders(host, directory: base, project: project.path)
    #expect(parent == "/sample")
    #expect(entries.map(\.name) == ["field-notes"])
    #expect(await host.requests("filesystem.browse").last == ["partialPath": .string("/sample/"), "cwd": .string(project.path)])
    let chat = Chat(id: "distance", projectID: project.id, title: "Check route", status: .idle, updatedAt: .now)
    let member = ProjectSettingsState.Member(environment: environment, project: project)
    #expect(Settings.projectDiagnosticsInput(member, activeEnvironment: environment.id, thread: chat)["threadId"] == .string(chat.id))
    #expect(Settings.projectDiagnosticsInput(member, activeEnvironment: "laptop", thread: chat)["threadId"] == nil)
    let rows = Settings.projectDiagnosticRows(["projectIndex": .string("unindexed"), "worktreeIndex": .null])
    #expect(rows[3].1 == "Not indexed")
    #expect(rows[3].2 == "Run fox index . in the project root.")
    #expect(rows[4].1 == "No worktree selected")
    #expect(rows[4].2 == "Open Settings from a chat in a worktree.")
  }

  @MainActor private func page(_ host: ProjectSettingsTestHost) throws -> Settings {
    let workspace = Workspace(host, Preferences(), Tabs(), live: false)
    workspace.permissions = ["settings:write", "orchestration:operate"]
    workspace.shell.projects = try JSONDecoder().decode([Project].self, from: Data(
      #"[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map","projectIcon":{"kind":"monogram","text":"TM","color":"violet"}}]"#.utf8))
    let settings = Settings(workspace)
    settings.selectProjectSettings("trail-map")
    settings.select(.projects)
    return settings
  }

  @MainActor private func control<T: NSControl>(_ type: T.Type, _ label: String, in view: NSView) -> T? {
    if let match = view as? T, match.accessibilityLabel() == label { return match }
    return view.subviews.lazy.compactMap { control(type, label, in: $0) }.first
  }

}

actor ProjectSettingsTestHost: ProjectSettingsHost, FoxServer {
  private nonisolated let fixture = FixtureServer()
  private var settings: [String: JSONValue]
  private var calls: [(String, [String: JSONValue])] = []
  private let configuration: [String: JSONValue]

  init(settings: [String: JSONValue] = [:], configuration: [String: JSONValue] = [:]) {
    self.settings = settings
    self.configuration = configuration
  }

  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func send(_ command: FoxCommand) async throws { try await fixture.send(command) }
  func providers() async throws -> [Provider] { await fixture.providers() }
  func folders(_ path: String) async throws -> [ServerFolder] { await fixture.folders(path) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fixture.terminal(ref, size: size) }

  func projectSettingsRequest(_ method: String, _ input: [String: JSONValue]) async throws -> JSONValue {
    calls.append((method, input))
    switch method {
    case "server.getSettings": return .object(settings)
    case "server.getConfig": return .object(configuration)
    case "filesystem.browse": return configuration["browse"] ?? .object([:])
    case "projects.readFile": return .object(["contents": configuration["file"] ?? .null])
    case "server.updateSettings":
      let patch = input["patch"]?.fields ?? [:]
      for (key, value) in patch {
        if key == "projectSettingsOverrides" {
          var overrides = settings[key]?.fields ?? [:]
          for (id, entry) in value.fields { overrides[id] = entry == .null ? nil : entry }
          settings[key] = .object(overrides)
        } else {
          settings[key] = value
        }
      }
      return .object(settings)
    default: return .object([:])
    }
  }

  func changeProject(_ command: [String: JSONValue]) async throws { calls.append(("dispatch", command)) }
  func requests(_ method: String) -> [[String: JSONValue]] { calls.filter { $0.0 == method }.map(\.1) }
}

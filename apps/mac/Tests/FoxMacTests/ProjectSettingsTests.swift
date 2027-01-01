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

  @MainActor @Test func checkoutConfirmationCountsChatsOutsideLocalShelfAndCarriesSequence() async throws {
    let snapshot = try JSONDecoder().decode(JSONValue.self, from: Data("""
      {"snapshotSequence":84,"threads":[
        {"id":"distance","projectId":"trail-map","lineage":{}},
        {"id":"older-route","projectId":"trail-map","lineage":{}},
        {"id":"distance-worker","projectId":"trail-map","lineage":{"relationshipToParent":"subagent"}},
        {"id":"note","projectId":"field-notes","lineage":{}}
      ]}
      """.utf8))
    let host = ProjectSettingsTestHost(configuration: ["removalSnapshot": snapshot])
    let settings = try page(host)
    let target = try #require(settings.projectTargets.first)
    let project = try #require(target.shell.projects.first)
    let checkout = ProjectSettingsState.Member(environment: target, project: project)
    let remote = ProjectSettingsState.Target(id: "laptop", label: "Field laptop", shell: target.shell,
      host: nil, server: nil, permissions: [])
    let other = ProjectSettingsState.Member(environment: remote, project: project)
    let plan = try await Settings.projectRemovalPlan([checkout], all: [checkout, other])
    #expect(plan.title == "Remove the folder “trail-map”?")
    #expect(plan.message.contains("/sample/trail-map"))
    #expect(plan.message.contains(target.label))
    #expect(plan.message.contains("Chats deleted from Fox: 2"))
    #expect(plan.sequences[target.id] == 84)
    try await settings.removeProjectCheckouts(plan.removals, all: [checkout, other], sequences: plan.sequences)
    let mutation = await host.requests("projects.mutate").last
    #expect(mutation?["snapshotSequence"] == .number(84))
    #expect(mutation?["expectedThreadIds"] == .array([.string("distance"), .string("distance-worker"), .string("older-route")]))
  }

  @Test func modelChoicesUseProviderInstanceCustomConfigurationAndVisibility() throws {
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"instanceId":"codex","driver":"codex","models":[
        {"slug":"gpt-5.4","name":"GPT-5.4"},{"slug":"gpt-5.3","name":"GPT-5.3"},
        {"slug":"unconfigured","name":"Unconfigured","isCustom":true}
      ]},{"instanceId":"claude","driver":"claudeAgent","models":[{"slug":"sonnet","name":"Claude Sonnet"}]}]
      """.utf8))
    let settings = try JSONDecoder().decode(JSONValue.self, from: Data("""
      {"providerInstances":{"codex":{"config":{"customModels":[{"slug":"trail-model","name":"Trail model"}]}}},
      "providerModelPreferences":{"codex":{"hiddenModels":["gpt-5.3"],"modelOrder":["trail-model","gpt-5.4"]}}}
      """.utf8)).fields
    let choices = ProjectSettingsValues.models(providers: providers, settings: settings)
    #expect(choices.map(\.model.name) == ["Trail model", "GPT-5.4", "Claude Sonnet"])
    #expect(choices.map(\.provider.instanceId) == ["codex", "codex", "claude"])
  }

  @MainActor @Test func disabledCheckoutProviderCannotBePickedOrSaved() async throws {
    let overrides: [String: JSONValue] = [
      "projectSettingsOverrides": .object([
        "trail-map": .object(["providerInstances": .object(["codex": .object(["enabled": .bool(false)])])]),
      ]),
    ]
    let host = ProjectSettingsTestHost(settings: overrides)
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let target = try #require(settings.projectTargets.first)
    let project = try #require(target.shell.projects.first)
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"instanceId":"codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
       {"instanceId":"claude","driver":"claudeAgent","models":[{"slug":"sonnet","name":"Claude Sonnet"}]}]
      """.utf8))
    settings.projectSettings.providers[target.id] = providers
    #expect(settings.projectModel((target, project), in: overrides)?.instanceId == "claude")
    #expect(settings.projectModel((target, nil), in: overrides)?.instanceId == "codex")
    settings.saveProjectModel(FoxModel(instanceId: "codex", model: "gpt-5.4"), driver: "codex", targets: [(target, project)])
    await settings.projectSettings.operation?.value
    #expect(await host.requests("server.updateSettings").isEmpty)
    settings.workspace.providers = providers
    settings.workspace.projectDefaults = overrides
    #expect(settings.workspace.newProjectChatDefaults(project).model?.instanceId == "claude")
  }

  @MainActor @Test func actionShortcutAcceptsModifiedDeleteAndClearsEitherBareDelete() throws {
    func event(_ code: UInt16, _ flags: NSEvent.ModifierFlags, _ character: String) throws -> NSEvent {
      try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
        windowNumber: 0, context: nil, characters: character, charactersIgnoringModifiers: character,
        isARepeat: false, keyCode: code))
    }
    let forward = try event(117, [], "\u{f728}")
    let backward = try event(51, [], "\u{7f}")
    let modified = try event(117, .option, "\u{f728}")
    #expect(ProjectActionShortcut.capture(modified) == "alt+delete")
    #expect(!ProjectActionShortcut.clears(modified))
    #expect(ProjectActionShortcut.clears(forward))
    #expect(ProjectActionShortcut.clears(backward))
    #expect(ProjectActionShortcut.label("alt+delete") == "⌥⌦")
  }

  @MainActor @Test(arguments: ["server.updateSettings", "server.upsertKeybinding"])
  func actionSaveCanRetryWithSameIDAfterEitherWriteFails(method: String) async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let target = try #require(settings.projectTargets.first)
    let project = try #require(target.shell.projects.first)
    await host.failNext(method)
    var feedback: String?
    let draft: [String: JSONValue] = [
      "id": .string("check-route"), "name": .string("Check route"), "command": .string("cd trail-map\nswift test"),
      "icon": .string("test"), "runOnSettle": .bool(true), "runOnWorktreeCreate": .bool(false),
    ]
    settings.saveProjectAction(draft, binding: "alt+delete", targets: [(target, project)]) { feedback = $0 }
    await settings.projectSettings.operation?.value
    #expect(feedback?.contains("Could not save settings") == true)
    settings.saveProjectAction(draft, binding: "alt+delete", targets: [(target, project)]) { feedback = $0 }
    await settings.projectSettings.operation?.value
    #expect(feedback == nil)
    let persisted = try await host.projectSettingsRequest("server.getSettings", [:])
    #expect(ProjectSettingsValues.scripts(for: project, in: persisted.fields) == [.object(draft)])
    #expect(await host.requests("server.upsertKeybinding").last == [
      "command": .string("script.check-route.run"), "key": .string("alt+delete"),
    ])
  }

  @MainActor @Test func overviewLoadsAutomaticAndExplicitImagesWithoutOpeningDetails() async throws {
    let host = ProjectSettingsTestHost()
    let workspace = Workspace(host, Preferences(), Tabs(), live: false)
    workspace.shell.projects = try JSONDecoder().decode([Project].self, from: Data("""
      [{"id":"trail-map","name":"trail-map","path":"/sample/trail-map"},
       {"id":"field-notes","name":"field-notes","path":"/sample/field-notes","faviconPath":"images/icon.png"}]
      """.utf8))
    let settings = Settings(workspace)
    settings.select(.projects)
    settings.loadProjectImages()
    await settings.projectSettings.imageLoad?.value
    #expect(settings.projectSettings.images["current:trail-map"] != nil)
    #expect(settings.projectSettings.images["current:field-notes"] != nil)
    let resources = await host.requests("assets.createUrl")
    #expect(resources.contains(["_tag": .string("project-favicon"), "cwd": .string("/sample/trail-map")]))
    #expect(resources.contains(["_tag": .string("project-favicon"), "cwd": .string("/sample/field-notes"),
      "path": .string("images/icon.png")]))
  }

  @MainActor @Test func projectImageSearchQueriesTheChosenCheckoutAndTracksKeyboardSelection() async throws {
    let host = ProjectSettingsTestHost(configuration: [
      "images": .object(["entries": .array([
        .object(["path": .string("images/ridge.png")]), .object(["path": .string("images/loop.png")]),
      ])]),
    ])
    let settings = try page(host)
    let target = try #require(settings.projectTargets.first)
    let project = try #require(target.shell.projects.first)
    let member = ProjectSettingsState.Member(environment: target, project: project)
    let picker = ProjectImageSearch(member: member, host: host, style: settings.workspace.s,
      list: ProjectPickerList(height: 288), status: NSTextField(labelWithString: ""))
    picker.search("route")
    await picker.loading?.value
    await picker.thumbnailLoad?.value
    #expect(await host.requests("projects.searchEntries").last == [
      "cwd": .string("/sample/trail-map"), "query": .string("route"), "limit": .number(200),
      "kind": .string("file"), "imageOnly": .bool(true),
    ])
    #expect(picker.thumbnails["images/ridge.png"] != nil)
    #expect(picker.thumbnails["images/loop.png"] != nil)
    #expect(picker.selectedPath == "images/ridge.png")
    picker.move(1)
    #expect(picker.selectedPath == "images/loop.png")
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
    #expect(await host.requests("projects.mutate").last?["title"] == .string("field-notes"))
  }

  @MainActor @Test func projectNameCommitsWhileAnEarlierWriteIsPending() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    let field = try #require(control(ProjectNameField.self, "Project name", in: settings))
    settings.projectOperation("Could not save project") {
      try await host.changeProject(ProjectSettingsValues.command("project.update", project: "trail-map",
        fields: ["pinned": .bool(true)]))
    }
    field.stringValue = "field-notes"
    field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: field))
    await settings.projectSettings.operation?.value
    let changes = await host.requests("projects.mutate")
    #expect(changes.count == 2)
    #expect(changes.first?["pinned"] == .bool(true))
    #expect(changes.last?["title"] == .string("field-notes"))
  }

  @MainActor @Test func groupLabelAndScopeFollowRepositoryAcrossSettings() throws {
    let settings = try page(ProjectSettingsTestHost())
    settings.workspace.shell.projects = try JSONDecoder().decode([Project].self, from: Data("""
      [{"id":"trail-map","name":"checkouts","path":"/sample/checkouts","repositoryKey":"sample/trail-map","repositoryDisplayName":"trail-map"},
       {"id":"field-notes","name":"field-notes","path":"/sample/field-notes","repositoryKey":"sample/trail-map","repositoryDisplayName":"trail-map"}]
      """.utf8))
    settings.selectProjectSettings("field-notes")
    settings.projectSettings.checkout = "current:field-notes"
    settings.projectSettings.environment = "current"
    settings.redrawProjectSettings()
    #expect(control(ProjectNameField.self, "Project name", in: settings)?.stringValue == "trail-map")
    #expect(control(Choice.self, "Project", in: settings)?.titleOfSelectedItem == "trail-map")
    #expect(settings.sourceControl.project == "sample/trail-map")
    var projects = settings.workspace.shell.projects
    projects[1].hasCustomTitle = true
    #expect(ProjectSettingsValues.groupName(projects, key: "sample/trail-map") == "field-notes")
  }

  @MainActor @Test func importAndFinderUseTheRightMachines() throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    let local = try #require(settings.projectTargets.first)
    let project = try #require(local.shell.projects.first)
    let offline = ProjectSettingsState.Target(id: "offline", label: "Field laptop", shell: local.shell,
      host: nil, server: nil, permissions: [])
    #expect(Settings.projectImportTarget([offline, local])?.id == local.id)
    #expect(Settings.projectImportTarget([offline]) == nil)
    let localMember = ProjectSettingsState.Member(environment: local, project: project)
    let remoteMember = ProjectSettingsState.Member(environment: offline, project: project)
    #expect(Settings.projectGroupAllowsFinder([localMember], localID: local.id, localHost: "localhost"))
    #expect(!Settings.projectGroupAllowsFinder([localMember, remoteMember], localID: local.id, localHost: "localhost"))
    #expect(!Settings.projectGroupAllowsFinder([localMember], localID: local.id, localHost: "studio.example"))
  }

  @MainActor @Test func projectFolderMutationReportsFailureAndCanRetry() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    let target = try #require(settings.projectTargets.first)
    let project = try #require(target.shell.projects.first)
    let member = ProjectSettingsState.Member(environment: target, project: project)
    let fields: [String: JSONValue] = [
      "trackFolders": .array([.object(["name": .string("field-notes"), "path": .string("/sample/field-notes")])]),
    ]
    await host.failNext("projects.mutate")
    var error: String?
    settings.updateProjectFolder(member, fields: fields, failure: "Failed to add folder") { error = $0 }
    await settings.projectSettings.operation?.value
    #expect(error?.hasPrefix("Failed to add folder:") == true)
    settings.updateProjectFolder(member, fields: fields, failure: "Failed to add folder") { error = $0 }
    await settings.projectSettings.operation?.value
    #expect(error == nil)
    #expect(await host.requests("projects.mutate").map { $0["trackFolders"] } == [fields["trackFolders"], fields["trackFolders"]])
  }

  @MainActor @Test func commandEditorInsertsReturnAndPreservesExistingLines() {
    let style = Style(Preferences())
    let sheet = ProjectSettingsSheet("Edit action", "", style: style)
    let editor = sheet.commandEditor("cd trail-map\nprintf route")
    editor.setSelectedRange(NSRange(location: editor.string.utf16.count, length: 0))
    editor.insertNewline(nil)
    #expect(editor.string == "cd trail-map\nprintf route\n")
  }

  @MainActor @Test(arguments: ["defaultThreadEnvMode", "defaultModelSelection"])
  func laterCheckoutOverrideCanApplyToAll(key: String) async throws {
    let override: JSONValue = key == "defaultThreadEnvMode" ? .string("worktree")
      : try .encoded(FoxModel(instanceId: "codex", model: "gpt-5.4", options: [.init("fast", .toggle(true))]))
    let host = ProjectSettingsTestHost(settings: [
      "projectSettingsOverrides": .object(["field-notes": .object([key: override])]),
    ])
    let settings = try page(host)
    let target = try #require(settings.projectTargets.first)
    let second = try JSONDecoder().decode(Project.self, from: Data(
      #"{"id":"field-notes","name":"field-notes","path":"/sample/field-notes"}"#.utf8))
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    settings.projectSettings.providers[target.id] = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]"#.utf8))
    let menu = settings.projectSettingSourceMenu(key, targets: [(target, target.shell.projects.first), (target, second)])
    let item = try #require(menu.items.first { $0.title.hasPrefix("/sample/field-notes") }?.submenu?.items.first)
    #expect(item.title == "Apply to all")
    let action = try #require(item.action)
    let targetObject = try #require(item.target as? NSObject)
    _ = targetObject.perform(action, with: item)
    await settings.projectSettings.operation?.value
    let saved = try await host.projectSettingsRequest("server.getSettings", [:]).fields
    #expect(ProjectSettingsValues.overrides("trail-map", in: saved)[key] == override)
    #expect(ProjectSettingsValues.overrides("field-notes", in: saved)[key] == override)
  }

  @MainActor @Test func worktreeApprovalIdentifiesAndWritesToItsCheckout() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    settings.workspace.permissions.formUnion(["filesystem:read", "terminal:operate"])
    let first = try #require(settings.projectTargets.first)
    let project = try #require(first.shell.projects.first)
    let peerHost = ProjectSettingsTestHost()
    let peer = ProjectSettingsState.Target(id: "peer", label: "Field laptop", shell: first.shell,
      host: peerHost, server: peerHost, permissions: first.permissions)
    let members: [ProjectSettingsState.Member] = [.init(environment: first, project: project),
      .init(environment: peer, project: project)]
    for member in members {
      settings.projectSettings.details[member.key] = ["workspace.layoutCommands": .object([
        "commands": .array([.object(["kind": .string("create"), "command": .string("mkdir field-notes")])]),
      ])]
    }
    let rows = SettingsRows(settings.workspace.s, general: true, projectsPage: true)
    settings.projectWorktreeLayout(rows, members: members)
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    let views = descendants(try #require(rows.documentView))
    let labels = views.compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(labels.contains("Field laptop"))
    #expect(labels.contains("/sample/trail-map"))
    let approval = try #require(views.compactMap { $0 as? ActionButton }.last { $0.title == "Approve" })
    approval.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("workspace.approveLayoutCommands").isEmpty)
    #expect(await peerHost.requests("workspace.approveLayoutCommands") == [[
      "projectId": .string("trail-map"),
      "approvals": .array([.object(["kind": .string("create"), "command": .string("mkdir field-notes")])]),
    ]])
  }

  @MainActor @Test func projectNoticeAndCheckoutControlsWrapBeforeLabelsCollapse() throws {
    let style = Style(Preferences())
    let rows = SettingsRows(style, general: true, projectsPage: true)
    let notice = ProjectNotice(style, text:
      "Can't find a setting? Keep this project picked above and hop to any other settings page.")
    rows.block(notice)
    rows.section("Folders")
    let memory = style.button("Memory and handoffs", "book") {}
    let grouping = Choice("Grouping rule for /sample/trail-map", ["Use global default"], "Use global default") { _ in }
    let remove = style.button("Remove", nil) {}
    rows.item("Studio Mac", "/sample/trail-map", controls: [memory, grouping, remove])
    rows.setFrameSize(NSSize(width: 840, height: 600))
    rows.layout()
    let wideHeight = notice.frame.height
    let wideRowY = memory.frame.minY
    rows.setFrameSize(NSSize(width: 315, height: 600))
    rows.layout()
    #expect(notice.frame.height > wideHeight)
    #expect(memory.frame.minY > wideRowY)
    #expect(remove.frame.minY > memory.frame.minY)
    let row = try #require(memory.superview)
    #expect(grouping.frame.maxX <= row.bounds.width - 16)
    #expect(remove.frame.maxX <= row.bounds.width - 16)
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
    #expect(control(Choice.self, "Default workspace", in: settings)?.titleOfSelectedItem == "New folder copy")
  }

  @MainActor @Test func detailSavesAndResetsWorkspaceAndArchivesThroughTheHost() async throws {
    let host = ProjectSettingsTestHost(settings: ["defaultThreadEnvMode": .string("local")])
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let workspace = try #require(control(Choice.self, "Default workspace", in: settings))
    #expect(workspace.titleOfSelectedItem == "Project folder")
    workspace.selectItem(withTitle: "New folder copy")
    workspace.change()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("server.updateSettings").last == [
      "patch": .object(["projectSettingsOverrides": .object([
        "trail-map": .object(["defaultThreadEnvMode": .string("worktree")]),
      ])]),
    ])
    #expect(settings.workspace.newProjectChatDefaults(settings.workspace.shell.projects[0]).worktree)
    let resetWorkspace = try #require(control(ActionButton.self, "Reset Where a chat works to default", in: settings))
    resetWorkspace.invoke()
    await settings.projectSettings.operation?.value
    #expect(!settings.workspace.newProjectChatDefaults(settings.workspace.shell.projects[0]).worktree)
    #expect(await host.requests("server.updateSettings").last?["patch"]?.fields["projectSettingsOverrides"]?
      .fields["trail-map"] == .null)
    let archive = try #require(control(ActionButton.self, "Archive", in: settings))
    archive.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("projects.mutate").last?["archived"] == .bool(true))
    let icon = try #require(control(ActionButton.self, "Reset project icon to default", in: settings))
    icon.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("projects.mutate").last?["projectIcon"] == .null)
    #expect(await host.requests("projects.mutate").last?["faviconPath"] == .null)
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
    project.selectItem(withTitle: "trail-map")
    project.change()
    #expect(control(Choice.self, "Computer", in: settings)?.itemTitles == ["All computers", "Studio Mac"])
    let selectedProject = try #require(control(Choice.self, "Project", in: settings))
    selectedProject.selectItem(withTitle: "All projects")
    selectedProject.change()
    #expect(project.itemTitles == ["All projects", "field-notes", "trail-map"])
    let environment = try #require(control(Choice.self, "Computer", in: settings))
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

  @MainActor @Test func offlineCheckoutDoesNotBlockConnectedProjectDefaults() async throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    settings.loadProjectSettings()
    await settings.projectSettings.load?.value
    let local = try #require(settings.projectTargets.first)
    let offline = ProjectSettingsState.Target(id: "laptop", label: "Field laptop", shell: local.shell,
      host: nil, server: nil, permissions: [])
    settings.projectSettings.failures["laptop"] = "Disconnected"
    let model = FoxModel(instanceId: "codex", model: "gpt-5.4")
    settings.projectSettings.providers["current"] = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]"#.utf8))
    let project = try #require(local.shell.projects.first)
    settings.saveProjectModel(model, driver: "codex", targets: [(offline, project), (local, project)])
    await settings.projectSettings.operation?.value
    #expect(await host.requests("server.updateSettings").count == 1)
  }

  @MainActor @Test func pairedAutomaticModelUsesOnlyThePairedRoster() throws {
    let host = ProjectSettingsTestHost()
    let settings = try page(host)
    let local = try #require(settings.projectTargets.first)
    let remote = ProjectSettingsState.Target(id: "laptop", label: "Field laptop", shell: local.shell,
      host: host, server: host, permissions: local.permissions)
    let project = try #require(local.shell.projects.first)
    settings.workspace.providers = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"codex","driver":"codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]"#.utf8))
    settings.projectSettings.providers["laptop"] = try JSONDecoder().decode([Provider].self, from: Data(
      #"[{"instanceId":"claude","driver":"claudeAgent","models":[{"slug":"sonnet","name":"Claude Sonnet"}]}]"#.utf8))
    #expect(settings.projectModel((remote, project), in: [:]) == FoxModel(instanceId: "claude", model: "sonnet"))
    #expect(settings.projectModel((local, project), in: [:]) == FoxModel(instanceId: "codex", model: "gpt-5.4"))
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

  @MainActor @Test func aRefusedProjectChangeSaysWhy() async throws {
    let settings = try page(ProjectSettingsTestHost())
    settings.projectOperation("Failed to pin project") { throw FoxClientError.rejected("No folder selected.") }
    await settings.projectSettings.operation?.value
    #expect(settings.projectSettings.error == "Failed to pin project: No folder selected.")
    settings.projectOperation("Failed to pin project") { throw FoxClientError.rejected("RPC") }
    await settings.projectSettings.operation?.value
    #expect(settings.projectSettings.error == "Failed to pin project: The request failed.")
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
    #expect(await host.requests("projects.mutate").last?["projectId"] == .string(removed.id))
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
    #expect(mark.subviews.compactMap { ($0 as? NSImageView)?.image?.size } == [NSSize(width: 24, height: 24)])
    for symbol in ["folder-plus", "message-square-dashed", "compass"] {
      #expect(ProjectLucideArtwork.image(symbol) != nil)
    }
    let picker = ProjectIconChooser(scratch, style: settings.workspace.s)
    #expect(picker.value == scratch.projectIcon)
    let reset = try #require(control(ActionButton.self, "Reset project icon to default", in: settings))
    reset.invoke()
    await settings.projectSettings.operation?.value
    #expect(await host.requests("projects.mutate").last?["projectIcon"] == ProjectSettingsValues.scratchIcon)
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
    #expect(rows[4].1 == "No folder copy selected")
    #expect(rows[4].2 == "Open Settings from a chat in a folder copy.")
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
  private var failMethod: String?
  private let missing: Set<String>
  private(set) var configuration: [String: JSONValue]

  init(settings: [String: JSONValue] = [:], configuration: [String: JSONValue] = [:], missing: Set<String> = []) {
    self.missing = missing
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
    if missing.contains(method) { throw FoxClientError.unknownRequest }
    if failMethod == method {
      failMethod = nil
      throw FoxClientError.rejected("Write failed")
    }
    switch method {
    case "projects.searchEntries": return configuration["images"] ?? .object(["entries": .array([])])
    case "server.getSettings": return .object(settings)
    case "server.getConfig":
      if configuration["server.discoverSourceControl"] != nil {
        return .object(configuration.merging(["settings": .object(settings)]) { _, current in current })
      }
      return .object(configuration)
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
    default: return configuration[method] ?? .object([:])
    }
  }

  func projectSettingsAsset(_ resource: [String: String]) async throws -> Data {
    calls.append(("assets.createUrl", resource.mapValues(JSONValue.string)))
    guard let data = Data(base64Encoded:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==")
    else { throw FoxClientError.rejected("Missing sample image") }
    return data
  }

  func projectRemovalSnapshot() async throws -> ProjectRemovalSnapshot {
    let snapshot = configuration["removalSnapshot"] ?? .object(["snapshotSequence": .number(42), "threads": .array([])])
    guard let value = snapshot.decode(ProjectRemovalSnapshot.self) else {
      throw FoxClientError.rejected("Invalid removal snapshot")
    }
    return value
  }
  func failNext(_ method: String) { failMethod = method }
  func answer(_ method: String, with value: JSONValue) { configuration[method] = value }

  func requests(_ method: String) -> [[String: JSONValue]] { calls.filter { $0.0 == method }.map(\.1) }
}

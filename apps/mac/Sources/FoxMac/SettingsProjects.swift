import AppKit
import FoxKit

@MainActor
final class ProjectSettingsState {
  struct Target {
    let id, label: String
    let shell: ShellState
    let host: (any ProjectSettingsHost)?
    let server: (any FoxServer)?
    let permissions: Set<String>
  }

  struct Member {
    let environment: Target
    let project: Project

    var key: String { "\(environment.id):\(project.id)" }
    var groupingKey: String { project.groupingPreferenceKey(environment: environment.id == "current" ? "" : environment.id) }
    var scratch: Bool { (project.path as NSString).lastPathComponent == "scratch" }
  }

  var environment: String?
  var group: String?
  var checkout: String?
  var settings: [String: [String: JSONValue]] = [:]
  var policy: [String: AppearanceTerminalPolicy] = [:]
  var worktreePolicy: [String: String] = [:]
  var providers: [String: [Provider]] = [:]
  var keybindings: [String: SettingsKeybindings] = [:]
  var foxAgents: [String: JSONValue] = [:]
  var images: [String: NSImage] = [:]
  var details: [String: [String: JSONValue]] = [:]
  var failures: [String: String] = [:]
  var loaded = false
  var saving = false
  var error: String?
  var warning: String?
  var load: Task<Void, Never>?
  var operation: Task<Void, Never>?
}

extension Settings {
  var projectTargets: [ProjectSettingsState.Target] {
    let owner = workspace.owner
    let root = owner?.root
    let current = owner?.destination
    let id = current?.environmentID ?? "current"
    let local = ProjectSettingsState.Target(id: id,
      label: current == nil ? (workspace.live ? "Connected environment" : "Studio Mac") : owner?.machine == "Server" ? current?.base.host ?? "Environment" : owner?.machine ?? "Environment",
      shell: workspace.shell, host: workspace.connected ? workspace.server as? any ProjectSettingsHost : nil,
      server: workspace.connected ? workspace.server : nil, permissions: workspace.permissions)
    var known = [local]
    if let root, let destination = root.destination, destination.environmentID != id {
      let workspace = root.workspace
      known.append(.init(id: destination.environmentID, label: root.machine, shell: workspace.shell,
        host: workspace.connected ? workspace.server as? any ProjectSettingsHost : nil,
        server: workspace.connected ? workspace.server : nil, permissions: workspace.permissions))
    }
    let included = Set(known.map(\.id))
    return known + (root?.pairedEnvironments ?? []).filter { !included.contains($0.environmentID) }.map { peer in
      let id = peer.environmentID
      let permissions = root?.pairedPermissions[id]
      let server = permissions == nil ? nil : root?.pairedServers[id]
      return .init(id: id, label: peer.base.host ?? "Paired environment",
        shell: root?.workspace.pairedProjectShells[id]?.1 ?? ShellState(),
        host: server, server: server, permissions: permissions ?? [])
    }
  }

  private func grouping(_ member: ProjectSettingsState.Member) -> String {
    ProjectSettingsValues.group(member.project, environment: member.environment.id,
      rule: (workspace.p.sidebarProjectGroupingOverrides?[member.groupingKey]
        ?? workspace.p.sidebarProjectGroupingMode)?.rawValue)
  }

  private var projectGroups: [[ProjectSettingsState.Member]] {
    let members = projectTargets.flatMap { target in
      target.shell.projects.map { ProjectSettingsState.Member(environment: target, project: $0) }
    }
    return Dictionary(grouping: members, by: grouping).values.sorted {
      let left = $0[0], right = $1[0]
      let comparison = left.project.name.localizedStandardCompare(right.project.name)
      return comparison == .orderedSame ? grouping(left) < grouping(right) : comparison == .orderedAscending
    }
  }

  func selectProjectSettings(_ id: String) {
    guard let member = projectGroups.lazy.flatMap({ $0 }).first(where: { $0.project.id == id }) else { return }
    projectSettings.group = grouping(member)
    projectSettings.checkout = nil
    projectSettings.environment = nil
    shareProjectSettingScope()
  }

  private func shareProjectSettingScope() {
    #if !FOX_STORE
      let id = workspace.owner?.destination?.environmentID ?? "current"
      let group = projectGroups.first { $0.first.map(grouping) == projectSettings.group } ?? []
      let local = group.filter { $0.environment.id == id }
      if projectSettings.environment == nil || projectSettings.environment == id {
        scopeProjectID = local.first?.project.id
        scopeCheckoutID = local.first { $0.key == projectSettings.checkout }?.project.id
      } else {
        scopeProjectID = nil
        scopeCheckoutID = nil
      }
    #endif
  }

  func redrawProjectSettings(at origin: NSPoint? = nil) {
    guard page == .projects else { return }
    let position = origin ?? subviews.compactMap { $0 as? SettingsRows }.first?.contentView.bounds.origin
    render()
    layoutSubtreeIfNeeded()
    if let position, let rows = subviews.compactMap({ $0 as? SettingsRows }).first {
      rows.contentView.scroll(to: position)
      rows.reflectScrolledClipView(rows.contentView)
    }
  }

  func loadProjectSettings() {
    projectSettings.load?.cancel()
    let targets = projectTargets
    let selected = projectGroups.first { $0.first.map(grouping) == projectSettings.group } ?? []
    projectSettings.load = Task { [weak self] in
      for target in targets {
        guard let self, !Task.isCancelled else { return }
        guard let host = target.host else {
          projectSettings.settings[target.id] = nil
          projectSettings.failures[target.id] = "Disconnected"
          continue
        }
        do {
          async let configuration = host.projectSettingsRequest("server.getConfig", [:])
          async let providers = target.server?.providers()
          let settings = try await host.projectSettingsRequest("server.getSettings", [:]).fields
          let config = try? await configuration
          let agents = try? await providers
          guard !Task.isCancelled else { return }
          projectSettings.settings[target.id] = settings
          let policy = config?.fields["managedPolicy"]
          projectSettings.policy[target.id] = policy?.decode(AppearanceTerminalPolicy.self)
          if policy?.fields["limits"]?.fields["worktreeLayoutCommands"] == .bool(false),
            let organization = policy?.fields["organization"]?.string {
            projectSettings.worktreePolicy[target.id] = "Managed by " + organization + "."
          } else {
            projectSettings.worktreePolicy[target.id] = nil
          }
          projectSettings.providers[target.id] = agents
          projectSettings.keybindings[target.id] = config?.decode(SettingsKeybindings.self)
          projectSettings.failures[target.id] = nil
          if target.id == targets.first?.id { workspace.projectDefaults = settings }
        } catch {
          guard !Task.isCancelled else { return }
          projectSettings.settings[target.id] = nil
          projectSettings.failures[target.id] = error.localizedDescription
        }
      }
      guard let self, !Task.isCancelled else { return }
      projectSettings.loaded = true
      redrawProjectSettings()
      for target in targets where !selected.isEmpty && target.permissions.contains("terminal:operate") {
        guard let host = target.host else { continue }
        do {
          let result = try await host.projectSettingsRequest("fox.agents", [:])
          guard !Task.isCancelled else { return }
          projectSettings.foxAgents[target.id] = result
        } catch {
          guard !Task.isCancelled else { return }
          projectSettings.foxAgents[target.id] = .string(error.localizedDescription)
        }
      }
      for member in selected {
        guard let host = member.environment.host else { continue }
        if let reader = member.environment.server as? any ProjectReader,
          let path = member.project.faviconPath,
          let data = try? await reader.asset(["_tag": "project-favicon", "cwd": member.project.path, "path": path]),
          !Task.isCancelled, data.count <= 4 * 1024 * 1024, let image = NSImage(data: data) {
          projectSettings.images[member.key] = image
          if targets.first?.id == member.environment.id { workspace.projectImages[member.project.id] = image }
        } else {
          projectSettings.images[member.key] = nil
        }
        let activeEnvironment = workspace.owner?.destination?.environmentID ?? "current"
        let thread = workspace.contextChat
        let diagnostics = Self.projectDiagnosticsInput(member, activeEnvironment: activeEnvironment, thread: thread)
        let inputs: [(String, [String: JSONValue])] = [
          ("workspace.listFolders", ["projectId": .string(member.project.id)]),
          ("workspace.scanFolders", ["workspaceRoot": .string(member.project.path)]),
          ("workspace.layoutCommands", ["projectId": .string(member.project.id)]),
          ("foxdb.diagnostics", diagnostics),
          ("projects.readFile", [
            "cwd": .string(member.project.path), "relativePath": .string("t3.json"), "allowMissing": .bool(true),
          ]),
        ]
        for (method, input) in inputs {
          if method == "foxdb.diagnostics" && !member.environment.permissions.contains("terminal:operate") { continue }
          if method != "foxdb.diagnostics" && (member.scratch || !member.environment.permissions.contains("filesystem:read")) { continue }
          do {
            let value = try await host.projectSettingsRequest(method, input)
            guard !Task.isCancelled else { return }
            projectSettings.details[member.key, default: [:]][method] = value
            if method == "projects.readFile" {
              let file: JSONValue?
              if value.fields["exists"] != .bool(false), let contents = value.fields["contents"]?.string {
                file = (try? JSONDecoder().decode(JSONValue.self, from: Data(contents.utf8))) ?? .string("invalid")
              } else {
                file = nil
              }
              projectSettings.details[member.key, default: [:]]["t3.json"] = file
              if member.environment.id == targets.first?.id {
                workspace.projectFiles[member.project.id] = file?.fields
              }
            }
          } catch {
            guard !Task.isCancelled else { return }
            projectSettings.details[member.key, default: [:]][method] = .string(error.localizedDescription)
          }
        }
      }
      redrawProjectSettings()
    }
  }

  func showProjectSettings() {
    let s = workspace.s
    let rows = SettingsRows(s, general: true, projectsPage: true)
    addSubview(rows)
    let state = projectSettings
    let targets = projectTargets
    let chosenTargets = targets.filter { state.environment == nil || state.environment == $0.id }
    let groups = projectGroups
    let visibleGroups = groups.map { group in
      group.filter { member in chosenTargets.contains { $0.id == member.environment.id } }
    }.filter { !$0.isEmpty }
    let group = groups.first { $0.first.map(grouping) == state.group } ?? []
    let members = group.filter { member in
      chosenTargets.contains { $0.id == member.environment.id } && (state.checkout == nil || state.checkout == member.key)
    }
    let select: (() -> Void) -> Void = { [weak self] change in
      guard let self else { return }
      change()
      shareProjectSettingScope()
      state.error = nil
      state.warning = nil
      redrawProjectSettings(at: .zero)
      if workspace.live { loadProjectSettings() }
    }
    let projectNames = ["All projects"] + distinctDisplayNames(visibleGroups.map { $0[0].project.name })
    let projectIndex = visibleGroups.firstIndex { grouping($0[0]) == state.group }
    let environmentNames = ["All environments"] + distinctDisplayNames(targets.map(\.label))
    let environmentIndex = targets.firstIndex { $0.id == state.environment }
    let project = Choice("Project", projectNames, projectNames[projectIndex.map { $0 + 1 } ?? 0]) { [weak self] value in
      guard let self, let index = projectNames.firstIndex(of: value) else { return }
      select {
        state.group = index == 0 ? nil : self.grouping(visibleGroups[index - 1][0])
        state.checkout = nil
      }
    }
    let environment = Choice("Environment", environmentNames, environmentNames[environmentIndex.map { $0 + 1 } ?? 0]) { value in
      guard let index = environmentNames.firstIndex(of: value) else { return }
      select {
        state.environment = index == 0 ? nil : targets[index - 1].id
        state.checkout = nil
      }
    }
    var scope: [(String, Choice)] = [
      ("Applying settings for", project), (state.environment == nil && state.checkout == nil ? "across" : "on", environment),
    ]
    let checkouts = group.filter { member in chosenTargets.contains { $0.id == member.environment.id } }
    if checkouts.count > 1, let machine = checkouts.first?.environment.id,
      checkouts.allSatisfy({ $0.environment.id == machine }) {
      let names = ["All checkouts"] + distinctDisplayNames(checkouts.map { $0.project.path })
      let active = checkouts.firstIndex { $0.key == state.checkout }
      let choice = Choice("Checkout", names, names[active.map { $0 + 1 } ?? 0]) { value in
        guard let index = names.firstIndex(of: value) else { return }
        select {
          state.checkout = index == 0 ? nil : checkouts[index - 1].key
          if index > 0 { state.environment = checkouts[index - 1].environment.id }
        }
      }
      scope.append(("in", choice))
    }
    rows.section("", framed: false, gapAfter: 24)
    for (item, group) in zip(project.itemArray.dropFirst(), visibleGroups) {
      let member = group[0]
      let image = if member.scratch && (member.project.projectIcon ?? .null) == .null && state.images[member.key] == nil {
        ProjectLucideArtwork.image("message-square-dashed", size: 13) ?? NSImage()
      } else {
        ProjectMark.image(member.project, style: s, fileImage: state.images[member.key])
      }
      image.size = NSSize(width: 13, height: 13)
      item.image = image
    }
    rows.block(ProjectScopeBar(scope, style: s), target: "Applying settings for")
    if let error = state.error ?? state.warning {
      rows.section("", gapAfter: 16)
      rows.item(error, multilineTitle: true)
    } else if state.saving {
      rows.section("", gapAfter: 16)
      rows.item("Saving…")
    } else if let failed = chosenTargets.first(where: {
      guard let failure = state.failures[$0.id] else { return false }
      return failure != "Disconnected"
    }) {
      rows.section("", gapAfter: 16)
      rows.item("Settings unavailable", state.failures[failed.id] ?? "", controls: [
        projectButton("Retry") { [weak self] in self?.loadProjectSettings() },
      ])
    }
    if state.group != nil && members.isEmpty {
      rows.section("", framed: false, gapAfter: 16)
      rows.item(group.isEmpty ? "This project is no longer available." :
        "This checkout is no longer available in the selected project and environment.",
        controls: [projectButton("Show all environments") { select { state.environment = nil; state.checkout = nil } }], multilineTitle: true)
      projectImportRow(rows, target: chosenTargets.first ?? targets[0])
    } else if let member = members.first {
      projectDetail(rows, member: member, members: members, all: group)
    } else {
      let target = chosenTargets.first ?? targets[0]
      let add = projectButton("Add project", icon: "folder.badge.plus", enabled: target.server != nil &&
        target.permissions.contains("orchestration:operate")) { [weak self] in
        self?.addProjectFromSettings(target)
      }
      rows.section("", framed: false, gapAfter: 16)
      rows.block(ProjectEmptyChoice(s, add: add), height: 174, target: "Choose a project")
      projectImportRow(rows, target: target)
      if !visibleGroups.isEmpty {
        rows.section("Your projects", gapAfter: 22)
        for group in visibleGroups {
          let member = group[0]
          let key = grouping(member)
          let open = projectButton(member.project.name) {
            select { state.group = key; state.checkout = nil }
          }
          rows.block(ProjectListEntry(s, member: member, image: state.images[member.key], open: open,
            remove: projectCanEdit(group) ? projectButton("Remove " + member.project.name, icon: "trash", destructive: true) {
              [weak self] in
              guard let self else { return }
              confirmProjectRemoval(group, all: groups.first { $0.first.map(grouping) == key } ?? group)
            } : nil), height: 45, target: member.project.name)
        }
      }
      projectActions(rows, targets: chosenTargets.map { ($0, nil) })
    }
    revealSearchTarget(in: rows)
  }

  func projectButton(
    _ title: String, icon: String? = nil, enabled: Bool = true,
    destructive: Bool = false, _ action: @escaping () -> Void
  ) -> ActionButton {
    let s = workspace.s
    let button = s.button(title, icon, action)
    if let icon {
      button.image = icon == "folder.badge.plus" ? ProjectLucideArtwork.image("folder-plus", size: 14)
        : NSImage(systemSymbolName: icon, accessibilityDescription: nil)?
          .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
    }
    if icon != nil && !title.isEmpty { button.imagePosition = .imageLeading }
    button.imageHugsTitle = true
    button.font = s.font(-1)
    button.contentTintColor = destructive ? s.red : s.text
    button.attributedTitle = NSAttributedString(string: title, attributes: [
      .font: s.font(-1), .foregroundColor: destructive ? s.red : s.text,
    ])
    button.isEnabled = enabled
    button.alphaValue = enabled ? 1 : 0.55
    button.paint(s.panel, 8, (destructive ? s.red : s.muted).withAlphaComponent(0.7))
    return button
  }

  private func projectCanEdit(_ members: [ProjectSettingsState.Member]) -> Bool {
    !projectSettings.saving && members.allSatisfy {
      $0.environment.host != nil && $0.environment.permissions.contains("orchestration:operate")
    }
  }

  func projectOperation(_ failure: String, run: @escaping () async throws -> Void) {
    guard !projectSettings.saving else { return }
    projectSettings.saving = true
    projectSettings.error = nil
    projectSettings.operation = Task { [weak self] in
      do { try await run() }
      catch { self?.projectSettings.error = failure + ": " + error.localizedDescription }
      guard let self else { return }
      projectSettings.saving = false
      projectSettings.operation = nil
      redrawProjectSettings()
      if workspace.live { loadProjectSettings() }
    }
  }

  private func changeProjectMembers(_ members: [ProjectSettingsState.Member], _ fields: [String: JSONValue], failure: String) {
    guard projectCanEdit(members) else { return }
    projectOperation(failure) {
      for member in members {
        guard let host = member.environment.host else { continue }
        try await host.changeProject(ProjectSettingsValues.command("project.update", project: member.project.id, fields: fields))
      }
    }
  }

  private func projectDetail(_ rows: SettingsRows, member: ProjectSettingsState.Member,
    members: [ProjectSettingsState.Member], all: [ProjectSettingsState.Member]
  ) {
    let project = member.project
    let editable = projectCanEdit(members)
    rows.section("", framed: false, gapAfter: 24)
    let notice = ProjectNotice(workspace.s, text:
      "Can't find a setting? Keep this project picked above and hop to any other settings page.")
    rows.block(notice, height: 46)
    rows.section("", gapAfter: 27)
    if !editable {
      rows.item(members.count > 1 ? "Shared settings require permission to change every checkout in this group."
        : "This connection cannot change this project.", multilineTitle: true)
    }
    let name = ProjectNameField(project.name, style: workspace.s, enabled: editable) { [weak self] newName in
      guard let self else { return }
      if newName.isEmpty {
        self.projectSettings.error = "Project title cannot be empty"
        self.redrawProjectSettings()
      } else if newName != project.name {
        self.changeProjectMembers(members, ["title": .string(newName)], failure: "Failed to rename project")
      }
    }
    let resetName = members.allSatisfy(\.scratch) && members.contains { $0.project.name != "No project" }
      ? projectReset("Reset project name to default", enabled: editable) {
        self.changeProjectMembers(members, ["title": .string("No project")], failure: "Failed to rename project")
      } : nil
    rows.item("Name", "The shared name for this project group in the sidebar and chat lists.",
      controls: [name], reset: resetName)
    let icon = project.projectIcon?.fields ?? [:]
    let iconText = icon["emoji"]?.string ?? icon["name"]?.string ?? icon["text"]?.string
    let description = [iconText, icon["color"]?.string].compactMap { $0 }.joined(separator: " · ")
    let saveIcon: (JSONValue, JSONValue) -> Void = { [weak self] icon, path in
      self?.changeProjectMembers(members, ["projectIcon": icon, "faviconPath": path],
        failure: "Failed to update project icon")
    }
    let resetIcon = members.contains {
      ($0.project.projectIcon ?? .null) != ProjectSettingsValues.defaultIcon(scratch: $0.scratch)
        || $0.project.faviconPath != nil
    } ? projectReset("Reset project icon to default", enabled: editable) {
      self.projectOperation("Failed to update project icon") {
        for member in members {
          try await member.environment.host?.changeProject(ProjectSettingsValues.command(
            "project.update", project: member.project.id, fields: [
              "projectIcon": ProjectSettingsValues.defaultIcon(scratch: member.scratch), "faviconPath": .null,
            ]))
        }
      }
    } : nil
    let chooseIcon = projectButton("Choose icon", enabled: editable) { [weak self] in self?.chooseProjectIcon(project, save: saveIcon) }
    let chooseFile = projectButton("Choose file", enabled: editable) { [weak self] in self?.chooseProjectIconFile(member, save: saveIcon) }
    rows.item("Project icon", description.isEmpty ? project.faviconPath ?? "Automatic" : description,
      controls: [ProjectSettingsMark(project, scratch: member.scratch, style: workspace.s, size: 24,
        image: projectSettings.images[member.key]), chooseIcon, chooseFile], reset: resetIcon)
    if !all.allSatisfy(\.scratch) && all.allSatisfy({ $0.environment.permissions.contains("orchestration:operate") }) {
      rows.item("Pin", "Pinned projects come first in project pickers.", controls: [
        SettingsSwitch("Pin project", on: all.contains { $0.project.pinnedAt != nil }, enabled: projectCanEdit(all)) {
          self.changeProjectMembers(all, ["pinned": .bool($0)], failure: $0 ? "Failed to pin project" : "Failed to unpin project")
        },
      ])
      let archived = all.allSatisfy { $0.project.archivedAt != nil }
      rows.item("Archive", archived ? "Hidden from project pickers. Chats and files are kept."
        : "Hides the project from project pickers. Chats and files are kept.", controls: [
          projectButton(archived ? "Unarchive" : "Archive", enabled: projectCanEdit(all)) {
            self.changeProjectMembers(all, ["archived": .bool(!archived)],
              failure: archived ? "Failed to unarchive project" : "Failed to archive project")
          },
        ])
    }
    projectChatDefaults(rows, members: members)
    projectActions(rows, targets: members.map { ($0.environment, $0.project) })
    projectRepositories(rows, members: members)
    projectWorktreeLayout(rows, members: members)
    projectCheckouts(rows, members: members, all: all)
    projectDiagnostics(rows, members: members)
    rows.section("Danger", gapAfter: 48)
    let partial = members.count < all.count
    let title = partial ? "Remove checkout" : members.count > 1 ? "Remove this project everywhere" : "Remove project"
    let descriptionText = partial
      ? "Deletes the selected machine's checkout entries and their chats. Other machines and files on disk are not touched."
      : members.count > 1 ? "Deletes all \(members.count) checkout entries and their chats on every machine. Files on disk are not touched."
      : "Deletes the project entry and its chats. Files on disk are not touched."
    rows.item(title, descriptionText, controls: [
      projectButton(partial ? title : members.count > 1 ? "Remove all entries" : title,
        icon: "trash", enabled: editable, destructive: true) { self.confirmProjectRemoval(members, all: all) },
    ])
  }

  func projectReset(_ label: String, enabled: Bool, action: @escaping () -> Void) -> ActionButton {
    let button = workspace.s.button("", "arrow.counterclockwise", action)
    button.setAccessibilityLabel(label)
    button.toolTip = label
    button.isEnabled = enabled
    return button
  }

  private func projectCheckouts(_ rows: SettingsRows, members: [ProjectSettingsState.Member], all: [ProjectSettingsState.Member]) {
    rows.section("Checkouts", gapAfter: 25)
    rows.item("", "Grouping rule decides how each checkout joins project groups in the sidebar. Changing it can move a checkout to a different project.")
    let rules = ["inherit", "repository", "repository_path", "separate"]
    let names = ["Use global default", "Group by repository", "Group by repository path", "Keep separate"]
    for member in members {
      let selection = workspace.p.sidebarProjectGroupingOverrides?[member.groupingKey]?.rawValue ?? "inherit"
      let choice = Choice("Grouping rule for " + member.project.path + " on " + member.environment.label,
        names, names[rules.firstIndex(of: selection) ?? 0]) { value in
        guard let index = names.firstIndex(of: value) else { return }
        self.change { prefs in
          var overrides = prefs.sidebarProjectGroupingOverrides ?? [:]
          overrides[member.groupingKey] = ProjectGroupingMode(rawValue: rules[index])
          prefs.sidebarProjectGroupingOverrides = overrides
        }
        self.projectSettings.group = self.grouping(member)
        self.shareProjectSettingScope()
        self.redrawProjectSettings()
      }
      if selection == "inherit" {
        let global = workspace.p.sidebarProjectGroupingMode?.rawValue ?? "repository"
        choice.shownTitle = "Default (" + names[rules.firstIndex(of: global) ?? 1] + ")"
      }
      var controls: [NSView] = [
        projectButton("Memory and handoffs", icon: "book",
          enabled: member.environment.host != nil && !projectSettings.saving) { [weak self] in
          self?.showProjectMemory(member)
        },
        choice,
      ]
      if members.count > 1 {
        controls.append(projectButton("Remove", enabled: projectCanEdit([member])) {
          self.confirmProjectRemoval([member], all: all)
        })
      }
      rows.item(member.environment.label, member.project.path, controls: controls)
    }
  }

  private func confirmProjectRemoval(_ members: [ProjectSettingsState.Member], all: [ProjectSettingsState.Member]) {
    guard let window, projectCanEdit(members), let first = members.first else { return }
    let removals = members.map { member in
      (member, member.environment.shell.chats.filter { $0.projectID == member.project.id }.map(\.id))
    }
    let count = removals.reduce(0) { $0 + $1.1.count }
    let partial = members.count < all.count
    let alert = NSAlert()
    alert.messageText = partial ? "Remove checkout?" : "Remove \(first.project.name)?"
    alert.informativeText = "This removes \(count) chats from Fox. Files on disk are kept."
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: partial ? "Remove checkout" : "Remove project").hasDestructiveAction = true
    alert.beginSheetModal(for: window) { response in
      guard response == .alertSecondButtonReturn, self.projectCanEdit(members) else { return }
      self.projectOperation("Failed to remove project") {
        try await self.removeProjectCheckouts(removals, all: all)
        if !partial { self.projectSettings.group = nil }
        self.projectSettings.checkout = nil
      }
    }
  }
  static func projectDiagnosticsInput(_ member: ProjectSettingsState.Member, activeEnvironment: String,
    thread: Chat?
  ) -> [String: JSONValue] {
    var input: [String: JSONValue] = ["projectId": .string(member.project.id)]
    if activeEnvironment == member.environment.id, let thread, thread.projectID == member.project.id {
      input["threadId"] = .string(thread.id)
    }
    return input
  }

  func removeProjectCheckouts(_ removals: [(ProjectSettingsState.Member, [String])],
    all: [ProjectSettingsState.Member]
  ) async throws {
    var removed: [(ProjectSettingsState.Member, [String])] = []
    var failure: Error?
    for (member, chats) in removals {
      do {
        guard let host = member.environment.host else { throw FoxClientError.rejected("Disconnected") }
        try await host.changeProject(ProjectSettingsValues.removal(project: member.project.id, chats: chats,
          sequence: member.environment.shell.snapshotSequence))
        removed.append((member, chats))
      } catch {
        failure = error
        break
      }
    }
    let gone = Set(removed.map { $0.0.key })
    let remaining = all.filter { !gone.contains($0.key) }
    let owner = workspace.owner?.root
    let active = workspace.owner?.destination?.environmentID ?? "current"
    let root = owner?.workspace ?? workspace
    for (member, chats) in removed {
      let next = remaining.first { $0.environment.id == member.environment.id } ?? remaining.first
      if member.environment.id == active {
        let drafts = root.drafts.filter { $0.value.newChat?.projectID == member.project.id && !$0.value.launched }
        if let next, next.environment.id != active, !drafts.isEmpty {
          guard let peer = owner?.pairedEnvironments.first(where: { $0.environmentID == next.environment.id })
          else { throw FoxClientError.rejected("Could not move drafts to \(next.environment.label).") }
          let moved = drafts.mapValues { draft in
            var saved = draft.projectDraftSnapshot
            saved.moveToProject(next.project)
            return saved
          }
          try await root.storeMovedProjectDrafts(moved, on: peer)
          for view in [root] + (owner?.children.map(\.workspace) ?? []) {
            let ids = Set(drafts.keys)
            for id in ids { view.drafts[id] = nil }
            SavedWorkspace.removeDraftTabs(ids, from: &view.tabs)
            view.displayTab()
          }
        } else {
          for draft in drafts.values {
            draft.moveToProject(next?.project)
            if next == nil { draft.files = [] }
            draft.visible?.refresh()
          }
        }
        for id in chats { root.drafts[id]?.files = [] }
        owner?.scheduleSave()
      } else if workspace.live,
        let peer = owner?.pairedEnvironments.first(where: { $0.environmentID == member.environment.id }) {
        try await moveSavedCheckoutDrafts(from: peer, member: member, to: next, removedChatIDs: chats, in: root)
      }
    }
    if let failure { throw failure }
  }

  private func moveSavedCheckoutDrafts(from peer: Destination, member: ProjectSettingsState.Member,
    to next: ProjectSettingsState.Member?, removedChatIDs: [String], in root: Workspace
  ) async throws {
    let defaults = UserDefaults.standard
    guard defaults.data(forKey: peer.key) != nil else { return }
    let key = try await NativeKeychain().workspaceKey(peer)
    guard let data = defaults.data(forKey: peer.key) else { return }
    var saved = try SavedWorkspace.open(data, using: key)
    let drafts = saved.drafts.filter { $0.value.newChat?.projectID == member.project.id }
    let moved = drafts.mapValues { value in
      var draft = value
      draft.moveToProject(next?.project)
      return draft
    }
    if let next, next.environment.id != member.environment.id, !moved.isEmpty {
      let owner = root.owner
      if next.environment.id == owner?.destination?.environmentID {
        let activeTab = root.tabs.active
        for (id, draft) in moved {
          root.drafts[id] = draft.restoreProjectDraft(root.p)
          root.tabs.open(id)
        }
        if let activeTab { root.tabs.active = activeTab }
        root.displayTab()
        owner?.save()
      } else {
        guard let destination = owner?.pairedEnvironments.first(where: { $0.environmentID == next.environment.id })
        else { throw FoxClientError.rejected("Could not move drafts to \(next.environment.label).") }
        try await root.storeMovedProjectDrafts(moved, on: destination)
      }
      saved.removeMovedProjectDrafts(Set(drafts.keys))
    } else {
      saved.drafts.merge(moved) { _, moved in moved }
    }
    for id in removedChatIDs { saved.drafts[id] = nil }
    defaults.set(try saved.sealed(using: key), forKey: peer.key)
  }

}

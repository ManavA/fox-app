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
    var address: String? = nil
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
  var imageChecks: [String: (signature: String, at: Date)] = [:]
  var imageLoad: Task<Void, Never>?
  var details: [String: [String: JSONValue]] = [:]
  var failures: [String: String] = [:]
  var loaded = false
  var saving = false
  var error: String?
  var warning: String?
  var load: Task<Void, Never>?
  var operation: Task<Void, Never>?
  var operationGeneration = 0
  var redrawAfterRename = false
}

extension Settings {
  var projectTargets: [ProjectSettingsState.Target] {
    let owner = workspace.owner
    let root = owner?.root
    let current = owner?.destination
    let id = current?.environmentID ?? "current"
    let local = ProjectSettingsState.Target(id: id,
      label: current == nil ? (workspace.live ? "Connected environment" : "Studio Mac") : owner?.machine == "Server" ? current?.base.host ?? "Environment" : owner?.machine ?? "Environment",
      shell: workspace.ownShell, host: workspace.connected ? workspace.server as? any ProjectSettingsHost : nil,
      server: workspace.connected ? workspace.server : nil, permissions: workspace.permissions,
      address: current?.base.absoluteString)
    var known = [local]
    if let root, let destination = root.destination, destination.environmentID != id {
      let workspace = root.workspace
      known.append(.init(id: destination.environmentID, label: root.machine, shell: workspace.ownShell,
        host: workspace.connected ? workspace.server as? any ProjectSettingsHost : nil,
        server: workspace.connected ? workspace.server : nil, permissions: workspace.permissions,
        address: destination.base.absoluteString))
    }
    let included = Set(known.map(\.id))
    return known + (root?.pairedEnvironments ?? []).filter { !included.contains($0.environmentID) }.map { peer in
      let id = peer.environmentID
      let permissions = root?.pairedPermissions[id]
      let server = permissions == nil ? nil : root?.pairedServers[id]
      return .init(id: id, label: root?.computers.first { $0.id == id }?.name ?? peer.base.host ?? "Paired environment",
        shell: root?.workspace.pairedProjectShells[id]?.1 ?? ShellState(),
        host: server, server: server, permissions: permissions ?? [], address: peer.base.absoluteString)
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
      let comparison = projectGroupName($0).localizedStandardCompare(projectGroupName($1))
      return comparison == .orderedSame ? grouping(left) < grouping(right) : comparison == .orderedAscending
    }
  }

  private func projectGroupName(_ members: [ProjectSettingsState.Member]) -> String {
    guard let first = members.first else { return "" }
    return ProjectSettingsValues.groupName(members.map(\.project), key: grouping(first))
  }

  func selectProjectSettings(_ id: String) {
    guard let member = projectGroups.lazy.flatMap({ $0 }).first(where: { $0.project.id == ComputerID.local(id) && (ComputerID.computer(id) == nil || $0.environment.id == ComputerID.computer(id))
    }) else { return }
    projectSettings.group = grouping(member)
    projectSettings.checkout = nil
    projectSettings.environment = nil
    shareProjectSettingScope()
  }

  private func shareProjectSettingScope() {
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
  }

  func scopedProjectSettingsURL(base: URL, route: String) -> URL {
    let url = base.appending(path: "settings/" + route)
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
    var query = components.queryItems ?? []
    let group = projectGroups.first { $0.first.map(grouping) == projectSettings.group }
    if let member = group?.first, let key = projectSettings.group {
      let projectKey = member.scratch ? "\0no-project"
        : key == member.key ? Self.webCheckoutKey(member) : key
      query.append(URLQueryItem(name: "project", value: projectKey))
    }
    if let environment = projectSettings.environment {
      query.append(URLQueryItem(name: "machine", value: environment))
    }
    if let checkout = group?.first(where: { $0.key == projectSettings.checkout }) {
      query.append(URLQueryItem(name: "checkout", value: Self.webCheckoutKey(checkout)))
    }
    if !query.isEmpty { components.queryItems = query }
    return components.url ?? url
  }

  private static func webCheckoutKey(_ member: ProjectSettingsState.Member) -> String {
    var path = member.project.path.trimmingCharacters(in: .whitespacesAndNewlines)
    let windows = path.hasPrefix("\\\\") || path.hasPrefix("//") || path.dropFirst().hasPrefix(":")
    if windows { path = path.replacingOccurrences(of: "/", with: "\\").lowercased() }
    while path.count > 1, path.hasSuffix("/") || (windows && path.hasSuffix("\\") && !path.hasSuffix(":\\")) {
      path.removeLast()
    }
    return member.environment.id + ":" + path
  }

  func redrawProjectSettings(at origin: NSPoint? = nil) {
    guard page == .projects else { return }
    if origin == nil, (window?.firstResponder as? NSTextView)?.delegate is ProjectNameField {
      projectSettings.redrawAfterRename = true
      return
    }
    projectSettings.redrawAfterRename = false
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
      loadProjectImages()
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

  func loadProjectImages() {
    projectSettings.imageLoad?.cancel()
    let members = projectGroups.flatMap { $0 }
    let keys = Set(members.map(\.key))
    projectSettings.images = projectSettings.images.filter { keys.contains($0.key) }
    projectSettings.imageChecks = projectSettings.imageChecks.filter { keys.contains($0.key) }
    projectSettings.imageLoad = Task { [weak self] in
      for member in members {
        guard let self, !Task.isCancelled else { return }
        let project = member.project
        let signature = project.path + "\n" + (project.faviconPath ?? "")
        if let checked = projectSettings.imageChecks[member.key], checked.signature == signature,
          Date().timeIntervalSince(checked.at) < 60, project.projectIcon == nil || project.projectIcon == .null { continue }
        guard !member.scratch, project.projectIcon == nil || project.projectIcon == .null else {
          projectSettings.images[member.key] = nil
          projectSettings.imageChecks[member.key] = nil
          continue
        }
        guard let host = member.environment.host else { continue }
        if projectSettings.imageChecks[member.key]?.signature != signature {
          projectSettings.images[member.key] = nil
        }
        var input = ["_tag": "project-favicon", "cwd": project.path]
        input["path"] = project.faviconPath
        let data = try? await host.projectSettingsAsset(input)
        guard !Task.isCancelled else { return }
        let image = data.flatMap { $0.count <= 4 * 1024 * 1024 ? NSImage(data: $0) : nil }
        projectSettings.images[member.key] = image
        projectSettings.imageChecks[member.key] = (signature, Date())
        if member.environment.id == (workspace.owner?.destination?.environmentID ?? "current") {
          workspace.projectImages[project.id] = image
        }
      }
      guard let self, !Task.isCancelled, !(window?.firstResponder is NSTextView) else { return }
      redrawProjectSettings()
    }
  }

  static func projectScopeEnvironments(_ targets: [ProjectSettingsState.Target], members: [ProjectSettingsState.Member]?)
    -> [ProjectSettingsState.Target]
  {
    guard let members else { return targets }
    let ids = Set(members.map { $0.environment.id })
    return targets.filter { ids.contains($0.id) }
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
    let titles = Dictionary(uniqueKeysWithValues: groups.map { (grouping($0[0]), projectGroupName($0)) })
    let nameCounts = Dictionary(grouping: visibleGroups, by: { titles[grouping($0[0])] ?? $0[0].project.name })
      .mapValues(\.count)
    let projectOptions = [ProjectScopeChoice.Option(title: "All projects")] + visibleGroups.map { group in
      let member = group[0]
      return ProjectScopeChoice.Option(title: titles[grouping(member)] ?? member.project.name,
        detail: Self.projectListDescription(group, includeMachines: true),
        offline: group.allSatisfy { $0.environment.host == nil })
    }
    let projectIndex = visibleGroups.firstIndex { grouping($0[0]) == state.group }.map { $0 + 1 } ?? 0
    let scopeTargets = Self.projectScopeEnvironments(targets, members: state.group == nil || group.isEmpty ? nil : group)
    let environmentOptions = [ProjectScopeChoice.Option(title: "All environments")] + scopeTargets.map { target in
      ProjectScopeChoice.Option(title: target.label, detail: target.address ?? "", offline: target.host == nil)
    }
    let environmentIndex = scopeTargets.firstIndex { $0.id == state.environment }.map { $0 + 1 } ?? 0
    let project = ProjectScopeChoice("Project", options: projectOptions, selected: projectIndex, style: s) {
      [weak self] index in
      guard let self else { return }
      select {
        state.group = index == 0 ? nil : self.grouping(visibleGroups[index - 1][0])
        state.checkout = nil
      }
    }
    let environment = ProjectScopeChoice("Environment", options: environmentOptions, selected: environmentIndex, style: s) { index in
      select {
        state.environment = index == 0 ? nil : scopeTargets[index - 1].id
        state.checkout = nil
      }
    }
    var scope: [(String, Choice)] = [
      ("Applying settings for", project), (state.environment == nil && state.checkout == nil ? "across" : "on", environment),
    ]
    let checkouts = group.filter { member in chosenTargets.contains { $0.id == member.environment.id } }
    if checkouts.count > 1, let machine = checkouts.first?.environment.id,
      checkouts.allSatisfy({ $0.environment.id == machine }) {
      let options = [ProjectScopeChoice.Option(title: "All checkouts")] + checkouts.map {
        ProjectScopeChoice.Option(title: $0.project.path, detail: $0.environment.label, offline: $0.environment.host == nil)
      }
      let active = checkouts.firstIndex { $0.key == state.checkout }.map { $0 + 1 } ?? 0
      let choice = ProjectScopeChoice("Checkout", options: options, selected: active, style: s) { index in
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
        ProjectMark.image(member.project, style: s, fileImage: group.lazy.compactMap { state.images[$0.key] }.first)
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
      if let target = Self.projectImportTarget(chosenTargets) { projectImportRow(rows, target: target) }
    } else if let member = members.first {
      projectDetail(rows, member: member, members: members, all: group)
    } else {
      let target = chosenTargets.first(where: { $0.server != nil && $0.permissions.contains("orchestration:operate") })
        ?? chosenTargets.first ?? targets[0]
      let add = projectButton("Add project", icon: "folder.badge.plus", enabled: target.server != nil &&
        target.permissions.contains("orchestration:operate")) { [weak self] in
        self?.addProjectFromSettings(target)
      }
      rows.section("", framed: false, gapAfter: 16)
      rows.block(ProjectEmptyChoice(s, add: add), height: 174, target: "Choose a project")
      if let target = Self.projectImportTarget(chosenTargets) { projectImportRow(rows, target: target) }
      if !visibleGroups.isEmpty {
        rows.section("Your projects", gapAfter: 22)
        for group in visibleGroups {
          let member = group[0]
          let key = grouping(member)
          let title = titles[key] ?? member.project.name
          let open = projectButton(title) {
            select { state.group = key; state.checkout = nil }
          }
          rows.block(ProjectListEntry(s, member: member, title: title, image: group.lazy.compactMap { state.images[$0.key] }.first,
            detail: Self.projectListDescription(group, includeMachines: nameCounts[title, default: 0] > 1), open: open,
            remove: projectCanEdit(group) ? projectButton("Remove " + title, icon: "trash", destructive: true) {
              [weak self] in
              guard let self else { return }
              confirmProjectRemoval(group, all: groups.first { $0.first.map(grouping) == key } ?? group)
            } : nil), height: 45, target: title)
        }
      }
      projectActions(rows, targets: chosenTargets.map { ($0, nil) })
    }
    revealSearchTarget(in: rows)
  }

  static func projectImportTarget(_ targets: [ProjectSettingsState.Target]) -> ProjectSettingsState.Target? {
    targets.first { $0.host != nil && $0.server != nil }
  }

  static func projectGroupAllowsFinder(_ members: [ProjectSettingsState.Member], localID: String?, localHost: String?) -> Bool {
    guard let localID, let localHost, ["localhost", "127.0.0.1", "::1", "[::1]"].contains(localHost),
      !members.isEmpty else { return false }
    return members.allSatisfy { $0.environment.id == localID }
  }

  static func projectListDescription(_ group: [ProjectSettingsState.Member], includeMachines: Bool) -> String {
    guard let first = group.first else { return "" }
    var parts = group.allSatisfy { $0.project.archivedAt != nil } ? ["Archived"] : []
    if includeMachines {
      for label in group.map({ $0.environment.label }) where !parts.contains(label) { parts.append(label) }
    }
    parts.append(first.project.path)
    return parts.joined(separator: " · ")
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
    button.settingsImageInsets = icon != nil && !title.isEmpty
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
    !projectSettings.saving && projectMembersWritable(members)
  }

  private func projectMembersWritable(_ members: [ProjectSettingsState.Member]) -> Bool {
    let current = projectTargets
    return members.allSatisfy { member in
      current.contains {
        $0.id == member.environment.id && $0.host != nil && $0.permissions.contains("orchestration:operate")
      }
    }
  }

  func projectOperation(_ failure: String, enqueue: Bool = false, completion: ((String?) -> Void)? = nil,
    run: @escaping () async throws -> Void
  ) {
    guard enqueue || !projectSettings.saving else {
      completion?("Another settings change is being saved.")
      return
    }
    let previous = projectSettings.operation
    projectSettings.operationGeneration += 1
    let generation = projectSettings.operationGeneration
    projectSettings.saving = true
    projectSettings.error = nil
    projectSettings.operation = Task { [weak self] in
      await previous?.value
      let message: String?
      do {
        try await run()
        message = nil
      } catch {
        message = failure + ": " + error.localizedDescription
      }
      guard let self else { return }
      if let message { projectSettings.error = message }
      if generation == projectSettings.operationGeneration {
        projectSettings.saving = false
        projectSettings.operation = nil
      }
      completion?(message)
      guard generation == projectSettings.operationGeneration else { return }
      redrawProjectSettings()
      if workspace.live { loadProjectSettings() }
    }
  }

  private func changeProjectMembers(_ members: [ProjectSettingsState.Member], _ fields: [String: JSONValue],
    failure: String, enqueue: Bool = false
  ) {
    guard projectMembersWritable(members) else { return }
    projectOperation(failure, enqueue: enqueue) {
      let targets = self.projectTargets
      for member in members {
        guard let target = targets.first(where: { $0.id == member.environment.id }),
          let host = target.host, target.permissions.contains("orchestration:operate")
        else { throw FoxClientError.rejected("Cannot change this project on \(member.environment.label).") }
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
    rows.block(notice)
    rows.section("", gapAfter: 27)
    let writable = projectMembersWritable(members)
    if !writable {
      rows.item(members.count > 1 ? "Shared settings require permission to change every checkout in this group."
        : "This connection cannot change this project.", multilineTitle: true)
    }
    let groupName = projectGroupName(all)
    let name = ProjectNameField(groupName, style: workspace.s, enabled: writable) { [weak self] newName in
      guard let self else { return }
      if newName.isEmpty {
        self.projectSettings.error = "Project title cannot be empty"
        Task { [weak self] in self?.redrawProjectSettings() }
      } else if newName != groupName {
        self.changeProjectMembers(members, ["title": .string(newName)], failure: "Failed to rename project", enqueue: true)
      }
    }
    name.afterEditing = { [weak self] in
      guard let self, self.projectSettings.redrawAfterRename else { return }
      Task { [weak self] in self?.redrawProjectSettings() }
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
    let fileCheckout = members.first {
      $0.environment.host != nil && $0.environment.permissions.contains("filesystem:read")
    }
    let chooseFile = projectButton("Choose file", enabled: editable && fileCheckout != nil) { [weak self] in
      guard let fileCheckout else { return }
      guard let self else { return }
      self.chooseProjectIconFile(fileCheckout,
        allowsFinder: Self.projectGroupAllowsFinder(members, localID: self.workspace.owner?.destination?.environmentID,
          localHost: self.workspace.owner?.destination?.base.host), save: saveIcon)
    }
    rows.item("Project icon", description.isEmpty ? project.faviconPath ?? "Automatic" : description,
      controls: [ProjectSettingsMark(project, scratch: member.scratch, style: workspace.s, size: 24,
        image: members.lazy.compactMap { self.projectSettings.images[$0.key] }.first), chooseIcon, chooseFile], reset: resetIcon)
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
    let groupingHelp = NSTextField(wrappingLabelWithString:
      "Grouping rule decides how each checkout joins project groups in the sidebar. Changing it can move a checkout to a different project.")
    groupingHelp.font = workspace.s.font(-2.5)
    groupingHelp.textColor = workspace.s.muted
    rows.block(ProjectInsetLabel(groupingHelp), height: 52, target: "Checkout grouping")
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
      rows.item(member.environment.label, member.project.path, controls: controls, multilineTitle: true)
    }
  }

  struct ProjectRemovalPlan {
    let removals: [(ProjectSettingsState.Member, [String])]
    let sequences: [String: Int]
    let title: String
    let message: String
    let partial: Bool
  }

  static func projectRemovalPlan(_ members: [ProjectSettingsState.Member], all: [ProjectSettingsState.Member])
    async throws -> ProjectRemovalPlan
  {
    var snapshots: [String: ProjectRemovalSnapshot] = [:]
    for member in members where snapshots[member.environment.id] == nil {
      guard let host = member.environment.host else { throw FoxClientError.disconnected }
      snapshots[member.environment.id] = try await host.projectRemovalSnapshot()
    }
    guard let first = members.first else { throw FoxClientError.rejected("No checkout selected.") }
    var count = 0
    let removals = members.map { member in
      let chats = snapshots[member.environment.id]?.threads.filter { $0.projectId == member.project.id } ?? []
      count += chats.filter(\.listed).count
      return (member, chats.map(\.id))
    }
    let partial = members.count < all.count
    let kind = partial ? "checkout" : "project"
    let chatText = count == 1 ? "chat" : "chats"
    let deletion = count > 0 ? " and delete its \(count) \(chatText)" : ""
    let title = "Remove \(kind) \"\(first.project.name)\"\(deletion)?"
    let location = members.count == 1
      ? "Path: \(first.project.path)\nEnvironment: \(first.environment.label)"
      : "This removes \(members.count) grouped project entries."
    let archived = count > 0 ? "Those chats and any archived chats are deleted from Fox."
      : "Any archived chats are deleted from Fox."
    let scope = partial ? "Other entries in this grouped project are unaffected."
      : "This removes only the project entries, not the files on disk."
    let message = [location, archived + " Provider sessions are kept.", scope, "This action cannot be undone."]
      .joined(separator: "\n")
    return ProjectRemovalPlan(removals: removals, sequences: snapshots.mapValues(\.snapshotSequence),
      title: title, message: message, partial: partial)
  }

  private func confirmProjectRemoval(_ members: [ProjectSettingsState.Member], all: [ProjectSettingsState.Member]) {
    guard let window, projectCanEdit(members) else { return }
    projectOperation("Failed to read project chats") {
      let plan = try await Self.projectRemovalPlan(members, all: all)
      let alert = NSAlert()
      alert.messageText = plan.title
      alert.informativeText = plan.message
      alert.addButton(withTitle: "Cancel")
      alert.addButton(withTitle: plan.partial ? "Remove checkout" : "Remove project").hasDestructiveAction = true
      let response = await alert.beginSheetModal(for: window)
      guard response == .alertSecondButtonReturn, self.projectMembersWritable(members) else { return }
      do {
        try await self.removeProjectCheckouts(plan.removals, all: all, sequences: plan.sequences)
      } catch {
        self.projectSettings.error = "Failed to remove project: " + error.localizedDescription
        return
      }
      if !plan.partial { self.projectSettings.group = nil }
      self.projectSettings.checkout = nil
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
    all: [ProjectSettingsState.Member], sequences: [String: Int] = [:]
  ) async throws {
    var removed: [(ProjectSettingsState.Member, [String])] = []
    var failure: Error?
    for (member, chats) in removals {
      do {
        guard let host = member.environment.host else { throw FoxClientError.rejected("Disconnected") }
        try await host.changeProject(ProjectSettingsValues.removal(project: member.project.id, chats: chats,
          sequence: sequences[member.environment.id] ?? member.environment.shell.snapshotSequence))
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

import AppKit
import ImageIO
import FoxKit
import UniformTypeIdentifiers

extension Settings {
  func addProjectFromSettings(_ target: ProjectSettingsState.Target) {
    guard let window else { return }
    let sheet = ProjectSettingsSheet("Add project", target.label, style: workspace.s)
    sheet.note("Start or open a project")
    sheet.action("Local folder") { [weak self, weak sheet] in
      sheet?.dismiss()
      guard let self else { return }
      if target.id == (workspace.owner?.destination?.environmentID ?? "current") {
        self.window?.close()
        workspace.addProject()
      } else {
        showRemoteProjectFolder(target)
      }
    }
    sheet.note("Open a folder that already exists")
    if let server = target.server as? RemoteServer {
      sheet.action("New project") { [weak self, weak sheet] in
        sheet?.dismiss()
        guard let self else { return }
        prompt("New project", "Start a new Git repository from a name", submit: "Create") { [weak self] name in
          self?.projectOperation("Failed to create project") {
            _ = try await server.createPaletteProject(named: name)
          }
        }
      }
      sheet.action("Git URL") { [weak self, weak sheet] in
        sheet?.dismiss()
        self?.chooseProjectClone(target, server: server)
      }
      let offered = projectSettings.settings[target.id]?["offeredSourceControlProviders"]?.fields ?? [:]
      for (kind, label) in [("github", "GitHub"), ("gitlab", "GitLab"), ("bitbucket", "Bitbucket"), ("azure-devops", "Azure DevOps")] {
        guard offered[kind] == .bool(true) || (offered[kind] == nil && kind == "github") else { continue }
        sheet.action(label + " repository") { [weak self, weak sheet] in
          sheet?.dismiss()
          self?.chooseProjectClone(target, server: server, provider: kind, label: label)
        }
      }
    }
    sheet.action("Import") { [weak self, weak sheet] in
      sheet?.dismiss()
      self?.showProjectImport(target)
    }
    sheet.present(on: window, submit: "Close") { nil }
  }

  private func chooseProjectClone(_ target: ProjectSettingsState.Target, server: RemoteServer,
    provider: String? = nil, label: String = "Git URL"
  ) {
    guard let window else { return }
    let sheet = ProjectSettingsSheet(provider == nil ? label : label + " repository",
      provider == nil ? "Clone from a remote URL" : "Clone a repository from " + label, style: workspace.s)
    let input = sheet.field(provider == nil ? "Git URL" : "Repository")
    input.placeholderString = provider == nil ? "https://example.com/owner/trail-map.git" : "owner/trail-map"
    sheet.present(on: window, submit: "Continue") { [weak self] in
      guard let self else { return nil }
      let query = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !query.isEmpty else { return provider == nil ? "Enter a Git URL." : "Enter a repository name." }
      self.projectOperation("Repository lookup failed") {
        let repository = if let provider {
          try await server.projectSettingsRequest("sourceControl.lookupRepository", [
            "provider": .string(provider), "repository": .string(query),
          ]).fields
        } else { [String: JSONValue]() }
        guard let url = provider == nil ? query : repository["url"]?.string else { throw FoxClientError.invalidFrame }
        let ssh = repository["sshUrl"]?.string
        let preferences = try? await server.hostPreferences()
        let path = Workspace.suggestedClonePath(url, base: preferences?.addProjectBaseDirectory,
          grouped: preferences?.ghqCloneLayout == true)
        guard let window = self.window else { return }
        let confirm = ProjectSettingsSheet("Clone repository", "Choose a destination folder on " + target.label, style: self.workspace.s)
        let protocolPicker = ssh == nil ? nil : confirm.choice("Protocol", ["HTTPS", "SSH"], "HTTPS")
        let folder = confirm.field("Destination folder", path)
        confirm.present(on: window, submit: "Clone") {
          let destination = folder.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          guard !destination.isEmpty else { return "Choose a destination folder." }
          if !target.permissions.contains("source-control:write") || !target.permissions.contains("orchestration:operate") {
            return "This connection needs permission to write source control and add projects."
          }
          self.projectOperation("Failed to clone repository") {
            _ = try await server.clonePaletteProject(remoteURL: protocolPicker?.titleOfSelectedItem == "SSH" ? ssh ?? url : url,
              to: destination)
          }
          return nil
        }
      }
      return nil
    }
  }

  private func showRemoteProjectFolder(_ target: ProjectSettingsState.Target) {
    guard let server = target.server as? any ServerFolderReader, let window else { return }
    let sheet = ProjectSettingsSheet("Local folder", "Choose a folder on \(target.label).", style: workspace.s)
    let field = sheet.field("Folder", "~/")
    sheet.present(on: window, submit: "Add project") { [weak self] in
      let path = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !path.isEmpty else { return "Folder is required." }
      self?.projectOperation("Failed to add project") {
        let separator = path.contains("\\") ? "\\" : "/"
        let directory = try await server.browseFolders(path.hasSuffix(separator) ? path : path + separator)
        let name = directory.parentPath.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init)
          ?? directory.parentPath
        try await server.send(.newProject(id: UUID().uuidString, title: name, path: directory.parentPath))
      }
      return nil
    }
  }

  func projectImportRow(_ rows: SettingsRows, target: ProjectSettingsState.Target) {
    rows.section("", gapAfter: 20)
    rows.item("Import projects and chats", target.label, controls: [
      projectButton("Import") { [weak self] in self?.showProjectImport(target) },
    ])
  }

  private func showProjectImport(_ target: ProjectSettingsState.Target) {
    guard let window else { return }
    let sheet = ProjectSettingsSheet("Import projects and chats", "Fox copies your chats. The originals stay as they are.", style: workspace.s)
    if let server = target.server as? RemoteServer, target.permissions.contains("orchestration:operate") {
      sheet.note("Projects and chats saved on \(target.label), also from their desktop apps")
      sheet.action("Codex and Claude Code") { [weak self, weak sheet] in
        sheet?.dismiss()
        self?.chooseProjectImportPeriod(server, target: target)
      }
      sheet.note("Chats from the file you download from ChatGPT or Claude")
      sheet.action("ChatGPT or Claude website") { [weak self, weak sheet] in
        sheet?.dismiss()
        self?.pickProjectImportFile(server, target: target)
      }
    } else {
      sheet.note("This computer is not connected, runs an older Fox, or does not let you add projects.")
    }
    sheet.present(on: window, submit: "Close") { nil }
  }

  private func chooseProjectImportPeriod(_ server: RemoteServer, target: ProjectSettingsState.Target) {
    guard let window else { return }
    let labels = ["30 days", "90 days", "1 year", "Everything"]
    let days: [JSONValue] = [.number(30), .number(90), .number(365), .null]
    let sheet = ProjectSettingsSheet("Import from Codex and Claude Code",
      "Fox copies your chats. The originals stay as they are.", style: workspace.s)
    let period = sheet.choice("Import chats from", labels, labels[0])
    let archived = sheet.check("Include archived Codex chats", false)
    sheet.present(on: window, submit: "Continue") { [weak self] in
      self?.scanProjectImports(server, target: target, days: days[max(0, period.indexOfSelectedItem)],
        includeArchived: archived.state == .on)
      return nil
    }
  }

  private func scanProjectImports(_ server: RemoteServer, target: ProjectSettingsState.Target,
    days: JSONValue, includeArchived: Bool
  ) {
    projectOperation("Could not scan for chats") { [weak self] in
      let period: [String: JSONValue] = ["days": days, "includeArchived": .bool(includeArchived)]
      let result = try await server.projectSettingsRequest("agentSessions.scan", period)
      let candidates = result.fields["candidates"]?.decode([AgentImportCandidate].self) ?? []
      guard let self, let window else { return }
      let sheet = ProjectSettingsSheet("Import from Codex and Claude Code",
        "Fox copies your chats. The originals stay as they are.", style: workspace.s)
      if candidates.isEmpty { sheet.note("No importable chats found.") }
      let choices = candidates.map { candidate in
        let sources = candidate.sources.map { $0 == "claudeAgent" ? "Claude Code" : $0.capitalized }
        return sheet.check("\(candidate.title) · \(candidate.threadCount) chats · " + sources.joined(separator: ", "),
          !candidate.alreadyImported)
      }
      sheet.action("Select all") { choices.forEach { $0.state = .on } }
      sheet.action("Select none") { choices.forEach { $0.state = .off } }
      sheet.present(on: window, submit: "Import") { [weak self] in
        let selected = zip(candidates, choices).filter { $0.1.state == .on }.map(\.0)
        guard !selected.isEmpty else { return "Choose projects to import." }
        self?.importProjectChats(server, target: target, period: period, candidates: selected)
        return nil
      }
    }
  }

  private func importProjectChats(_ server: RemoteServer, target: ProjectSettingsState.Target,
    period: [String: JSONValue], candidates: [AgentImportCandidate]
  ) {
    projectOperation("Could not import chats") {
      guard let window = self.window else { return }
      let sheet = ProjectSettingsSheet("Import from Codex and Claude Code", "", style: self.workspace.s)
      let title = sheet.note(candidates.first?.title ?? "")
      let position = sheet.note("")
      let bar = NSProgressIndicator()
      bar.isIndeterminate = false
      bar.minValue = 0
      bar.maxValue = Double(candidates.count)
      bar.setAccessibilityLabel("Import progress")
      sheet.block(bar)
      sheet.note("You can stop at any time. Chats already imported stay in Fox.")
      let job = Task { @MainActor in
        var imported = 0
        var continued = 0
        var skipped = 0
        var failures: [String] = []
        for (index, candidate) in candidates.enumerated() {
          if Task.isCancelled { break }
          title.stringValue = candidate.title
          position.stringValue = "Project \(index + 1) of \(candidates.count)"
          bar.doubleValue = Double(index)
          var latest: ProjectImportProgress?
          do {
            let existing = candidate.projectId ?? target.shell.projects.first { $0.path == candidate.path }?.id
            let id = existing ?? UUID().uuidString
            if existing == nil {
              try await server.send(.newProject(id: id, title: candidate.title, path: candidate.path))
            }
            try Task.checkCancellation()
            var input = period
            input["projectId"] = .string(id)
            input["expectedWorkspaceRoot"] = .string(candidate.path)
            for try await progress in server.importProjectChatPeriod(input) {
              latest = progress
              let count = "Chat \(progress.done) of \(progress.total)"
              position.stringValue = candidates.count == 1 ? count
                : "Project \(index + 1) of \(candidates.count), " + count.lowercased()
              bar.doubleValue = Double(index) + Double(progress.done) / Double(max(1, progress.total))
            }
            if !Task.isCancelled, latest == nil { throw FoxClientError.invalidFrame }
          } catch {
            if !Task.isCancelled { failures.append(candidate.title + ": " + error.localizedDescription) }
          }
          imported += latest?.importedCount ?? 0
          continued += latest?.continuedCount ?? 0
          skipped += latest?.skippedCount ?? 0
        }
        return (imported, continued, skipped, failures, Task.isCancelled)
      }
      sheet.present(on: window, submit: "Stop", showsCancel: false) {
        job.cancel()
        return nil
      }
      let (imported, continued, skipped, failures, stopped) = await job.value
      sheet.dismiss()
      let result = ProjectSettingsSheet(stopped ? "Import stopped" : "Import complete", "", style: self.workspace.s)
      result.note("\(imported) chats imported")
      if continued > 0 { result.note("\(continued) chats already continued in Fox") }
      if skipped > 0 { result.note("\(skipped) chats skipped") }
      for failure in failures { result.note("Could not import " + failure) }
      result.action("Import more") { [weak self, weak result] in
        result?.dismiss()
        self?.chooseProjectImportPeriod(server, target: target)
      }
      result.present(on: window, submit: "Done", showsCancel: false) { nil }
    }
  }

  func chooseProjectIcon(_ project: Project, save: @escaping (JSONValue, JSONValue) -> Void) {
    guard let window else { return }
    let sheet = ProjectSettingsSheet("Choose project icon", "Choose an icon, emoji, or monogram.", style: workspace.s)
    let picker = ProjectIconChooser(project, style: workspace.s)
    sheet.block(picker)
    sheet.present(on: window, submit: "Save icon") {
      guard let icon = picker.value else { return picker.validationMessage }
      save(icon, .null)
      return nil
    }
  }

  func chooseProjectIconFile(_ member: ProjectSettingsState.Member, allowsFinder: Bool, save: @escaping (JSONValue, JSONValue) -> Void) {
    guard let window, let host = member.environment.host else { return }
    let sheet = ProjectSettingsSheet("Choose project icon", member.project.name, style: workspace.s)
    let search = sheet.field("Search image files…")
    let status = sheet.note("")
    let results = ProjectPickerList(height: 288)
    sheet.block(results)
    let picker = ProjectImageSearch(member: member, host: host, style: workspace.s, list: results, status: status)
    search.pickerChange = { [weak picker] in picker?.search($0) }
    search.pickerMove = { [weak picker] in picker?.move($0) }
    picker.choose = { [weak sheet] path in
      sheet?.dismiss()
      save(.null, .string(path))
    }
    if allowsFinder {
      sheet.action("Open in Finder") { [weak sheet] in
        sheet?.dismiss()
        let panel = NSOpenPanel()
        panel.title = "Choose project icon"
        panel.prompt = "Select icon"
        panel.allowedContentTypes = [.image]
        panel.beginSheetModal(for: window) { response in
          if response == .OK, let url = panel.url { save(.null, .string(url.path)) }
        }
      }
    }
    sheet.present(on: window, submit: "Select icon") {
      guard let path = picker.selectedPath else { return picker.status.stringValue }
      save(.null, .string(path))
      return nil
    }
    picker.search("")
  }

  func updateProjectFolder(_ member: ProjectSettingsState.Member, fields: [String: JSONValue], failure: String,
    completion: ((String?) -> Void)? = nil
  ) {
    guard let host = member.environment.host else {
      completion?("Disconnected")
      return
    }
    projectOperation(failure, completion: completion) {
      try await host.changeProject(ProjectSettingsValues.command("project.update", project: member.project.id, fields: fields))
      if member.environment.permissions.contains("filesystem:read") {
        do {
          self.projectSettings.details[member.key, default: [:]]["workspace.listFolders"] =
            try await host.projectSettingsRequest("workspace.listFolders", ["projectId": .string(member.project.id)])
        } catch {
          self.projectSettings.details[member.key, default: [:]]["workspace.listFolders"] = .string(error.localizedDescription)
        }
      }
    }
  }

  func projectRepositories(_ rows: SettingsRows, members: [ProjectSettingsState.Member]) {
    let checkouts = members.filter { !$0.scratch }
    guard !checkouts.isEmpty else { return }
    rows.section("Repositories", gapAfter: 25)
    for member in checkouts {
      let data = projectSettings.details[member.key] ?? [:]
      let list = data["workspace.listFolders"]
      let folders = list?.fields["folders"]?.elements ?? member.project.trackedFolders ?? []
      let loading = workspace.live && member.environment.host != nil
        && member.environment.permissions.contains("filesystem:read") && list == nil
      let enabled = member.environment.host != nil && member.environment.permissions.contains("orchestration:operate")
        && !projectSettings.saving && !loading
      let canAdd = enabled && folders.count < 128
      rows.item(member.environment.label, member.project.path, controls: [
        projectButton("Add folder", icon: "plus", enabled: canAdd) { [weak self] in self?.addProjectFolder(member) },
      ])
      if loading && folders.isEmpty {
        rows.item("Loading folders…")
      } else if folders.isEmpty {
        rows.item("Repositories inside this folder are part of the project as soon as they are there. Add a folder to bring in one from somewhere else.",
          multilineTitle: true)
      }
      for folder in folders {
        let fields = folder.fields
        guard let name = fields["name"]?.string, let path = fields["path"]?.string else { continue }
        let label = ["git": "Git repository", "plain": "Folder", "missing": "Missing"][fields["state"]?.string ?? ""]
        let controls: [NSView] = fields["discovered"] == .bool(true) ? [] : [
          projectButton("Remove", enabled: enabled) { [weak self] in
            self?.updateProjectFolder(member, fields: ["untrackFolders": .array([.string(path)])], failure: "Failed to remove folder")
          },
        ]
        rows.item(label.map { name + " · " + $0 } ?? name, path, controls: controls)
      }
      for folder in data["workspace.scanFolders"]?.fields["folders"]?.elements ?? [] {
        let fields = folder.fields
        guard fields["source"] == .string("code-workspace"), let name = fields["name"]?.string,
          let path = fields["path"]?.string, !folders.contains(where: { $0.fields["path"] == .string(path) })
        else { continue }
        rows.item(name + " · In workspace file", path, controls: [
          projectButton("Add", enabled: canAdd) { [weak self] in
            self?.updateProjectFolder(member, fields: ["trackFolders": .array([.object(["name": .string(name), "path": .string(path)])])],
              failure: "Failed to add folder")
          },
        ])
      }
      if let failure = list?.string { rows.item(failure, multilineTitle: true) }
    }
  }

  private func addProjectFolder(_ member: ProjectSettingsState.Member) {
    guard let window, let host = member.environment.host else { return }
    let style = workspace.s
    let sheet = ProjectSettingsSheet("Add folder",
      "Track a repository or folder anywhere on this project's machine.", style: style)
    let base = member.project.path
    let separator = base.contains("\\") ? "\\" : "/"
    let field = sheet.field("Folder path", Self.projectFolderParent(base) ?? base + separator)
    field.placeholderString = "/path/to/repository"
    let canBrowse = member.environment.permissions.contains("filesystem:read")
    let results = ProjectPickerList(height: 228)
    sheet.block(results)
    var request: Task<Void, Never>?
    var listing: (query: String, parent: String, entries: [ServerFolder])?
    let load: (String) -> Void = { [weak field, weak results] path in
      guard let field, let results else { return }
      request?.cancel()
      guard canBrowse else {
        results.show([style.label("This connection cannot browse folders. Enter an absolute path.", -1, style.muted)])
        return
      }
      let directory = path.hasSuffix(separator) ? path : Self.projectFolderParent(path) ?? base + separator
      let filter = path.hasSuffix(separator) ? "" : path.split(separator: Character(separator)).last.map(String.init) ?? path
      results.show([style.label("Loading folders…", -1, style.muted)])
      request = Task { [weak field, weak results] in
        do {
          let (parent, folders) = try await Self.browseProjectFolders(host, directory: directory, project: base)
          guard !Task.isCancelled, let field, let results else { return }
          listing = (path, parent, folders)
          var buttons: [NSView] = []
          if let up = Self.projectFolderParent(parent) {
            buttons.append(style.button("..", "arrow.up") { [weak field] in field?.setPickerValue(up) })
          }
          let matches = folders.filter { filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter) }
          for folder in matches.prefix(100) {
            buttons.append(style.button(folder.name, "folder") { [weak field] in
              field?.setPickerValue(folder.fullPath.hasSuffix(separator) ? folder.fullPath : folder.fullPath + separator)
            })
          }
          if matches.count > 100 {
            buttons.append(style.label("\(matches.count - 100) more. Keep typing to narrow the list.", -1, style.muted))
          }
          if buttons.isEmpty { buttons.append(style.label("No folders found.", -1, style.muted)) }
          results.show(buttons)
        } catch {
          guard !Task.isCancelled else { return }
          results?.show([style.label(error.localizedDescription, -1, style.muted)])
        }
      }
    }
    field.pickerChange = load
    load(field.stringValue)
    sheet.present(on: window, submit: "Add folder", dismissOnSave: false) { [weak self, weak sheet] in
      guard let self, let sheet else { return nil }
      let path = field.stringValue
      guard path == path.trimmingCharacters(in: .whitespacesAndNewlines), !path.isEmpty
      else { return "Enter a folder path without leading or trailing spaces." }
      let absolute = path.hasPrefix("/") || path.hasPrefix("\\\\") || path.dropFirst().hasPrefix(":")
      let exact = listing?.query == path ? listing?.entries.first(where: { $0.name == path.split(separator: Character(separator)).last.map(String.init) })?.fullPath : nil
      let listed = path.hasSuffix(separator) && listing?.query == path ? listing?.parent : nil
      guard let full = listed ?? exact ?? (absolute ? path : nil)
      else { return "Choose a folder or enter an absolute path." }
      let trimmed = full.dropLast(full.hasSuffix(separator) ? 1 : 0)
      guard let baseName = trimmed.split(separator: Character(separator)).last.map(String.init),
        baseName == baseName.trimmingCharacters(in: .whitespacesAndNewlines), !baseName.hasSuffix(":")
      else { return "Enter a folder path without leading or trailing spaces." }
      let name = String(baseName.prefix(128))
      let selected = String(trimmed)
      sheet.beginSave()
      self.updateProjectFolder(member, fields: ["trackFolders": .array([.object(["name": .string(name), "path": .string(selected)])])],
        failure: "Failed to add folder") { [weak sheet = sheet] error in sheet?.finishSave(error) }
      return nil
    }
  }

  static func browseProjectFolders(_ host: any ProjectSettingsHost, directory: String, project: String
  ) async throws -> (String, [ServerFolder]) {
    let response = try await host.projectSettingsRequest("filesystem.browse", [
      "partialPath": .string(directory), "cwd": .string(project),
    ])
    return (response.fields["parentPath"]?.string ?? directory,
      response.fields["entries"]?.decode([ServerFolder].self) ?? [])
  }

  static func projectFolderParent(_ path: String) -> String? {
    let separator: Character = path.contains("\\") ? "\\" : "/"
    let trimmed = path.dropLast(path.last == separator ? 1 : 0)
    guard let end = trimmed.lastIndex(of: separator) else { return nil }
    let parent = String(trimmed[...end])
    if separator == "\\", path.hasPrefix("\\\\"), parent.split(separator: separator).count < 2 { return nil }
    return parent
  }

  func projectWorktreeLayout(_ rows: SettingsRows, members: [ProjectSettingsState.Member]) {
    let layouts = members.compactMap { member -> (ProjectSettingsState.Member, JSONValue)? in
      guard !member.scratch, member.environment.permissions.contains("filesystem:read"),
        let result = projectSettings.details[member.key]?["workspace.layoutCommands"],
        result.string != nil || result.fields["commands"]?.elements.isEmpty == false
      else { return nil }
      return (member, result)
    }
    for (member, result) in layouts {
      rows.section("Worktree layout", gapAfter: 25)
      if members.count > 1 {
        rows.item(member.environment.label, member.project.path, multilineTitle: true)
      }
      if let error = result.string {
        rows.item("Could not load the worktree layout commands", error, controls: [
          projectButton("Retry") { [weak self] in self?.loadProjectSettings() },
        ])
        continue
      }
      let commands = result.fields["commands"]?.elements ?? []
      let locked = projectSettings.worktreePolicy[member.environment.id]
      let canApprove = member.environment.permissions.contains("terminal:operate") && member.environment.host != nil
      rows.item(locked ?? "This project's t3.json sets up worktree chats with its own commands. They run on this environment's machine with your permissions, and only as approved here: a command whose text changes needs approval again.", multilineTitle: true)
      for value in commands {
        let command = value.fields
        guard let kind = command["kind"]?.string, let text = command["command"]?.string else { continue }
        let approved = command["approved"] == .bool(true)
        let title = kind == "create" ? "Create command" : "Remove command"
        let description = kind == "create" ? "Runs when a worktree chat starts, and when its folder is restored"
          : "Runs when a chat's worktree is removed"
        rows.item(title + " · " + (locked != nil ? "Off" : approved ? "Approved" : "Needs approval"),
          description, details: [text], controls: [
            projectButton(approved ? "Revoke" : "Approve", enabled: canApprove && !projectSettings.saving && (approved || locked == nil)) { [weak self] in
              guard let self, let host = member.environment.host else { return }
              projectOperation(approved ? "Could not revoke the approval" : "Could not approve the command") {
                _ = try await host.projectSettingsRequest("workspace.approveLayoutCommands", [
                  "projectId": .string(member.project.id),
                  "approvals": .array([.object(["kind": .string(kind), "command": approved ? .null : .string(text)])]),
                ])
              }
            },
          ])
      }
      if !canApprove {
        rows.item("This connection cannot approve commands. Use a client that can use the terminal.", multilineTitle: true)
      }
    }
  }

  func projectDiagnostics(_ rows: SettingsRows, members: [ProjectSettingsState.Member]) {
    let checkouts = members.filter { $0.environment.permissions.contains("terminal:operate") }
    guard !checkouts.isEmpty else { return }
    rows.section("FoxDB diagnostics", gapAfter: 25)
    for member in checkouts {
      let result = projectSettings.details[member.key]?["foxdb.diagnostics"]
      let data = result?.fields ?? [:]
      rows.item(member.project.path,
        result == nil ? "Checking FoxDB on this host…" : result?.string != nil
          ? "Could not load FoxDB diagnostics. Refresh to try again." : "",
        controls: [projectButton("Refresh") { [weak self] in self?.loadProjectSettings() }])
      guard !data.isEmpty else { continue }
      for (title, value, hint) in Self.projectDiagnosticRows(data) {
        let pair = ProjectDiagnosticEntry(workspace.s, title: title, value: value, hint: hint)
        rows.block(pair, target: title)
      }
    }
    var environments: Set<String> = []
    for member in checkouts where environments.insert(member.environment.id).inserted {
      projectFoxAgentRows(rows, target: member.environment)
    }
  }
  static func projectDiagnosticRows(_ data: [String: JSONValue]) -> [(String, String, String?)] {
    let binary = data["version"]?.fields ?? [:]
    let unavailable = "Unavailable"
    let install = "Install fox and foxd on this host."
    let retry = "Check FoxDB on this host and refresh."
    let indexLabels = ["indexed": "Indexed", "unindexed": "Not indexed"]
    let indexHints = ["busy": "FoxDB is busy. Wait for indexing to finish and refresh.",
      "migration-needed": "The FoxDB store needs a migration. Run fox index . on this host, then refresh."]
    let versionHints = ["too-old": "Update fox to a version that supports read-only diagnostics.",
      "missing": install, "unreadable": "Run fox --version on this host to check the executable."]
    let daemonHints = ["stopped": "Start foxd on this host.", "missing": install, "unavailable": retry]
    let mcpLabels = ["automatic": "Automatic", "unconfigured": "Not configured", "configured": "Configured",
      "disabled": "Disabled", "duplicate": "Configured twice"]
    let mcpHints = ["automatic": "Fox adds it to each session.", "unconfigured": "Configure FoxDB in MCP settings.",
      "disabled": "Enable foxdb in MCP settings.",
      "duplicate": "FoxDB is set up in Fox and in this agent. Keep one copy: remove it in Settings → Tools or from the agent's own configuration.",
      "unavailable": install]
    let daemon = data["daemon"]?.string ?? "unavailable"
    let index = data["projectIndex"]?.string ?? "unavailable"
    let worktree = data["worktreeIndex"]?.string
    let plugin = data["foxDev"]?.string ?? "disabled"
    let codex = data["codexFoxDev"]?.string
    func mcp(_ key: String, _ title: String) -> (String, String, String?) {
      let state = data[key]?.string ?? "unavailable"
      return (title, mcpLabels[state] ?? unavailable, mcpHints[state])
    }
    let projectHint = index == "unindexed" ? "Run fox index . in the project root."
      : index == "unavailable" ? indexHints[data["projectIndexHint"]?.string ?? ""] ?? retry : nil
    let worktreeHint = worktree == nil ? "Open Settings from a chat in a worktree."
      : worktree == "unindexed" ? "Use a FoxDB MCP tool from this worktree to index it."
      : worktree == "unavailable" ? indexHints[data["worktreeIndexHint"]?.string ?? ""] ?? retry : nil
    return [
      ("Fox executable", binary["path"]?.string ?? "Missing", binary["path"]?.string == nil ? install : nil),
      ("Fox version", binary["version"]?.string ?? unavailable, versionHints[binary["state"]?.string ?? ""]),
      ("Fox daemon", daemon.capitalized, daemonHints[daemon]),
      ("Project index", indexLabels[index] ?? unavailable, projectHint),
      ("Current worktree index", worktree.map { indexLabels[$0] ?? unavailable } ?? "No worktree selected", worktreeHint),
      mcp("claudeMcp", "Claude Code MCP"), mcp("codexMcp", "Codex MCP"),
      ("Claude Code fox-dev plugin", plugin.capitalized, plugin == "disabled" ? "Enable fox-dev in Claude Code settings." : nil),
      ("Codex fox-dev plugin", codex == "installed" ? "Installed" : codex == "disabled" ? "Disabled" : "Not installed",
        codex == "installed" ? nil : "Manage fox-dev in Codex plugin settings."),
    ]
  }

}


@MainActor
final class ProjectImageSearch {
  private let member: ProjectSettingsState.Member
  private let host: any ProjectSettingsHost
  private let style: Style
  private let list: ProjectPickerList
  let status: NSTextField
  var choose: ((String) -> Void)?
  private(set) var loading: Task<Void, Never>?
  private(set) var thumbnailLoad: Task<Void, Never>?
  private var requestedThumbnails: Set<String> = []
  private let rowHeight: CGFloat = 38
  private(set) var paths: [String] = []
  private(set) var thumbnails: [String: NSImage] = [:]
  private var selected = 0

  init(member: ProjectSettingsState.Member, host: any ProjectSettingsHost, style: Style,
    list: ProjectPickerList, status: NSTextField
  ) {
    self.member = member
    self.host = host
    self.style = style
    self.list = list
    self.status = status
    list.didScroll = { [weak self] in self?.loadThumbnails() }
  }

  deinit {
    loading?.cancel()
    thumbnailLoad?.cancel()
  }

  var selectedPath: String? { paths.indices.contains(selected) ? paths[selected] : nil }

  func move(_ distance: Int) {
    guard !paths.isEmpty else { return }
    selected = max(0, min(paths.count - 1, selected + distance))
    render()
  }

  func search(_ text: String) {
    loading?.cancel()
    thumbnailLoad?.cancel()
    thumbnailLoad = nil
    requestedThumbnails.removeAll()
    paths = []
    selected = 0
    list.show([])
    let query = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(256))
    status.stringValue = query.isEmpty ? "Indexing project files…" : "Searching project files…"
    let cwd = member.project.path
    loading = Task { [weak self, host] in
      do {
        if !query.isEmpty { try await Task.sleep(for: .milliseconds(120)) }
        let result = try await host.projectSettingsRequest("projects.searchEntries", [
          "cwd": .string(cwd), "query": .string(query), "limit": .number(200),
          "kind": .string("file"), "imageOnly": .bool(true),
        ])
        guard !Task.isCancelled, self != nil else { return }
        let paths = result.fields["entries"]?.elements.compactMap { $0.fields["path"]?.string } ?? []
        self?.paths = paths
        let resultPaths = Set(paths)
        self?.thumbnails = self?.thumbnails.filter { resultPaths.contains($0.key) } ?? [:]
        self?.requestedThumbnails = Set(self?.thumbnails.keys.map { $0 } ?? [])
        self?.status.stringValue = paths.isEmpty
          ? (query.isEmpty ? "No image files found." : "No matching image files.")
          : ""
        self?.render()
        self?.loadThumbnails()
      } catch {
        if !Task.isCancelled { self?.status.stringValue = error.localizedDescription }
      }
    }
  }

  private func loadThumbnails() {
    guard thumbnailLoad == nil, !paths.isEmpty else { return }
    let visible = list.contentView.bounds
    let first = min(paths.count, max(0, Int(visible.minY / rowHeight)))
    let count = max(8, Int(ceil(visible.height / rowHeight)) + 2)
    let missing = paths.dropFirst(first).prefix(count).filter { !requestedThumbnails.contains($0) }
    guard !missing.isEmpty else { return }
    let cwd = member.project.path
    requestedThumbnails.formUnion(missing)
    thumbnailLoad = Task { [weak self, host] in
      for path in missing {
        guard !Task.isCancelled, self != nil else { return }
        let data = try? await host.projectSettingsAsset(["_tag": "draft-workspace-file", "cwd": cwd, "path": path])
        guard !Task.isCancelled else { return }
        if let data, data.count <= 4 * 1024 * 1024, let image = Self.thumbnail(data) {
          self?.thumbnails[path] = image
          self?.render(revealSelection: false)
        }
      }
      self?.thumbnailLoad = nil
      self?.loadThumbnails()
    }
  }

  private static func thumbnail(_ data: Data) -> NSImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 64,
        kCGImageSourceCreateThumbnailWithTransform: true,
      ] as CFDictionary)
    else { return nil }
    return NSImage(cgImage: image, size: .zero)
  }

  private func render(revealSelection: Bool = true) {
    let fallback = NSImage(systemSymbolName: "photo", accessibilityDescription: nil)
    let rows = paths.enumerated().map { index, path in
      let title = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
      return ProjectPickerResult(style: style, title: title, detail: path, image: thumbnails[path] ?? fallback,
        highlighted: index == selected) { [weak self] in self?.choose?(path) }
    }
    list.show(rows, resetScroll: false, rowHeight: rowHeight)
    if revealSelection { list.reveal(selected, rowHeight: rowHeight) }
  }
}

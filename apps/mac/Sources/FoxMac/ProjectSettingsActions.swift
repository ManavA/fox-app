import AppKit
import FoxKit

extension Settings {
  typealias ProjectSettingTarget = (environment: ProjectSettingsState.Target, project: Project?)

  private func projectSettingStatus(_ key: String, targets: [ProjectSettingTarget]) -> String? {
    if !projectSettings.loaded { return "Loading…" }
    if targets.isEmpty { return "No available environment." }
    for (environment, _) in targets {
      if let policy = projectSettings.policy[environment.id], policy.locks(key) {
        return "Managed by \(policy.organization)."
      }
      if let failure = projectSettings.failures[environment.id] {
        return failure == "Disconnected" ? "Reconnect the selected environment to change this setting." : failure
      }
      if !environment.permissions.contains("settings:write") {
        return "This connection cannot change environment settings."
      }
    }
    return nil
  }

  private func saveProjectSetting(_ key: String, targets: [ProjectSettingTarget],
    value: @escaping (ProjectSettingTarget, [String: JSONValue]) -> JSONValue?,
    warning: String? = nil,
    afterSave: ((ProjectSettingTarget, any ProjectSettingsHost) async throws -> Void)? = nil
  ) {
    guard !projectSettings.saving else { return }
    projectSettings.warning = warning
    guard projectSettingStatus(key, targets: targets) == nil else {
      redrawProjectSettings()
      return
    }
    projectOperation("Could not save settings") {
      for target in targets {
        guard let host = target.environment.host else { continue }
        let current = try await host.projectSettingsRequest("server.getSettings", [:]).fields
        let patch = ProjectSettingsValues.patch(key, value: value(target, current), project: target.project?.id, in: current)
        let saved = try await host.projectSettingsRequest("server.updateSettings", ["patch": .object(patch)]).fields
        self.projectSettings.settings[target.environment.id] = saved
        if target.environment.id == self.workspace.owner?.destination?.environmentID ?? "current" {
          self.workspace.projectDefaults = saved
        }
        if key == "defaultProjectScripts" {
          let previous = ProjectSettingsValues.scripts(for: target.project, in: current)
          let effective = ProjectSettingsValues.scripts(for: target.project, in: saved)
          for id in previous.compactMap({ $0.fields["id"]?.string })
            where !effective.contains(where: { $0.fields["id"]?.string == id }) {
            try await self.removeUnusedProjectShortcut(id, target: target, settings: saved, host: host)
          }
        }
        try await afterSave?(target, host)
      }
    }
  }

  private func projectModel(_ target: ProjectSettingTarget, in settings: [String: JSONValue]) -> FoxModel? {
    let key = "defaultModelSelection"
    let override = target.project.flatMap { ProjectSettingsValues.overrides($0.id, in: settings)[key] }
    let legacy = settings["projectSettingsFolded"] != .bool(true) ? target.project?.defaultModelSelection : nil
    if let override { return override.decode(FoxModel.self) ?? workspace.defaultModel }
    return legacy ?? settings[key]?.decode(FoxModel.self) ?? workspace.defaultModel
  }

  func saveProjectModel(_ selection: FoxModel, driver: String?, targets: [ProjectSettingTarget],
    option: ModelSetting? = nil
  ) {
    let available = targets.filter { target in
      guard let roster = projectSettings.providers[target.environment.id] else { return true }
      return roster.contains { provider in
        provider.instanceId == selection.instanceId && (driver == nil || provider.driver == driver)
          && provider.acceptsMessages && provider.models.contains { $0.slug == selection.model }
      }
    }
    let skipped = targets.filter { target in
      !available.contains { $0.environment.id == target.environment.id }
    }.map { $0.environment.label }
    let names = skipped.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    let warning = names.isEmpty ? nil : "Model unavailable on \(names.joined(separator: ", ")). Kept the existing selection there."
    saveProjectSetting("defaultModelSelection", targets: available, value: { target, settings in
      let previous = self.projectModel(target, in: settings)
      var options = previous?.instanceId == selection.instanceId && previous?.model == selection.model
        ? previous?.options : nil
      if let option {
        options = (options ?? []).filter { $0.id != option.id } + [option]
      }
      return try? JSONValue.encoded(FoxModel(instanceId: selection.instanceId, model: selection.model, options: options))
    }, warning: warning)
  }

  private func inheritedProjectSetting(_ key: String, targets: [ProjectSettingTarget]) -> Bool {
    targets.contains {
      guard let id = $0.project?.id else { return false }
      return ProjectSettingsValues.overrides(id, in: projectSettings.settings[$0.environment.id] ?? [:])[key] != nil
    }
  }

  private func settingSource(_ title: String, _ key: String, targets: [ProjectSettingTarget]) -> ActionButton {
    let overridden = inheritedProjectSetting(key, targets: targets)
    let button = workspace.s.button("", "square.3.layers.3d") {}
    button.setAccessibilityLabel(title + (overridden ? " — Project override" : " — Inherited from environment"))
    button.toolTip = overridden ? "Project override" : "Inherited from environment"
    button.run = { [weak button] in
      guard let button else { return }
      let menu = NSMenu()
      let source = NSMenuItem(title: overridden ? "Project override" : "Inherited from environment", action: nil, keyEquivalent: "")
      menu.addItem(source)
      menu.addItem(.separator())
      menu.chatAction("Inherit from environment") {
        self.saveProjectSetting(key, targets: targets, value: { _, _ in nil })
      }
      menu.items.last?.isEnabled = overridden && self.projectSettingStatus(key, targets: targets) == nil
      menu.autoenablesItems = false
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.height), in: button)
    }
    return button
  }

  func projectChatDefaults(_ rows: SettingsRows, members: [ProjectSettingsState.Member]) {
    rows.section("New chats", gapAfter: 28)
    let targets: [ProjectSettingTarget] = members.map { ($0.environment, $0.project) }
    guard let target = targets.first else { return }
    let roster = projectSettings.providers[target.environment.id] ?? workspace.providers
    let models = roster.flatMap { agent in agent.models.map { (agent, $0) } }
    func model(_ target: ProjectSettingTarget) -> FoxModel? {
      projectModel(target, in: projectSettings.settings[target.environment.id] ?? [:])
    }
    let selection = model(target)
      ?? models.first.map { FoxModel(instanceId: $0.0.instanceId, model: $0.1.slug) }
    let selected = models.first { $0.0.instanceId == selection?.instanceId && $0.1.slug == selection?.model }
    let mixed = targets.dropFirst().contains { model($0) != model(target) }
    let key = "defaultModelSelection"
    let lock = projectSettingStatus(key, targets: targets)
    let enabled = lock == nil && !projectSettings.saving
    var modelControls: [NSView] = []
    if let selection {
      let label = mixed ? "Mixed" : selected?.1.name ?? selection.model
      let picker = projectButton(label, enabled: enabled) {}
      if workspace.s.dark {
        picker.paint(workspace.s.panel.mixed(toward: workspace.s.text, amount: 0.13), 8,
          workspace.s.muted.withAlphaComponent(0.7))
      }
      if let selected {
        picker.image = selected.0.icon(workspace.s, model: selection.model)
        picker.imagePosition = .imageLeading
      }
      picker.setAccessibilityLabel("Default model")
      picker.run = { [weak self, weak picker] in
        guard let self, let picker else { return }
        let menu = NSMenu()
        menu.appearance = workspace.appearance
        for provider in roster {
          let agent = NSMenuItem(title: provider.title, action: nil, keyEquivalent: "")
          agent.image = provider.icon(workspace.s)
          let options = NSMenu()
          options.addItem(withTitle: provider.title, action: nil, keyEquivalent: "")
          options.addItem(.separator())
          for model in provider.models {
            options.chatAction(model.name) { [weak self] in
              guard let self else { return }
              let value = FoxModel(instanceId: provider.instanceId, model: model.slug)
              saveProjectModel(value, driver: provider.driver, targets: targets)
            }
            options.items.last?.state = provider.instanceId == selection.instanceId && model.slug == selection.model ? .on : .off
          }
          agent.submenu = options
          menu.addItem(agent)
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: picker.bounds.height), in: picker)
      }
      modelControls.append(picker)
      if !mixed, let (provider, model) = selected, !model.options.isEmpty {
        let effort = model.options.first { $0.role == "effort" || $0.id == "reasoningEffort" }
        let activeEffort = effort.flatMap { option in
          selection.options?.first { $0.id == option.id }?.value ?? option.currentValue
        }
        let label = effort?.options?.first { activeEffort == .choice($0.id) }?.label ?? "Model options"
        let traits = projectButton(label, icon: "gauge.with.dots.needle.50percent", enabled: enabled) {}
        if workspace.s.dark {
          traits.paint(workspace.s.panel.mixed(toward: workspace.s.text, amount: 0.13), 8,
            workspace.s.muted.withAlphaComponent(0.7))
        }
        traits.setAccessibilityLabel("Model options")
        traits.run = { [weak self, weak traits] in
          guard let self, let traits else { return }
          let menu = NSMenu()
          menu.appearance = workspace.appearance
          for option in model.options {
            if !menu.items.isEmpty { menu.addItem(.separator()) }
            menu.addItem(withTitle: option.label, action: nil, keyEquivalent: "")
            let active = selection.options?.first { $0.id == option.id }?.value ?? option.currentValue
            let choices: [(String, ModelValue)] = option.type == "boolean"
              ? [("Off", .toggle(false)), ("On", .toggle(true))]
              : (option.options ?? []).map { ($0.label, .choice($0.id)) }
            for (label, value) in choices {
              menu.chatAction(label) { [weak self] in
                self?.saveProjectModel(selection, driver: provider.driver, targets: targets,
                  option: .init(option.id, value))
              }
              menu.items.last?.state = value == active ? .on : .off
            }
          }
          menu.popUp(positioning: nil, at: NSPoint(x: 0, y: traits.bounds.height), in: traits)
        }
        modelControls.append(traits)
      }
    }
    rows.item("Model", "Model for new chats in this project.", controls: modelControls,
      status: lock ?? (mixed ? "Defaults differ. Select one environment or choose a shared model to edit model options."
        : selection == nil ? "No providers available" : nil),
      reset: settingSource("Model", key, targets: targets))
    let workspaceKey = "defaultThreadEnvMode"
    let workspaceLock = projectSettingStatus(workspaceKey, targets: targets)
    let modes = Set(members.map { member in
      ProjectSettingsValues.workspaceMode(for: member.project,
        in: projectSettings.settings[member.environment.id] ?? [:],
        file: projectSettings.details[member.key]?["t3.json"]?.fields)
    })
    let mode = modes.count > 1 ? "Mixed" : modes.first == "worktree" ? "New worktree" : "Current checkout"
    let workspacePicker = Choice("Default workspace", ["Current checkout", "New worktree"] + (modes.count > 1 ? ["Mixed"] : []), mode) {
      [weak self] value in
      guard value != "Mixed" else { return }
      self?.saveProjectSetting(workspaceKey, targets: targets, value: { _, _ in
        .string(value == "New worktree" ? "worktree" : "local")
      })
    }
    workspacePicker.isEnabled = workspaceLock == nil && !projectSettings.saving
    rows.item("Workspace", "Where new chats in this project start.", controls: [workspacePicker],
      status: workspaceLock, reset: settingSource("Workspace", workspaceKey, targets: targets))
  }

  func projectActions(_ rows: SettingsRows, targets: [ProjectSettingTarget]) {
    let environmentWide = targets.first?.project == nil
    let key = "defaultProjectScripts"
    rows.section(environmentWide ? "Default actions" : "Actions", gapAfter: environmentWide ? 48 : 25,
      subtitle: environmentWide ? "Inherited by every project on this environment unless overridden." : nil)
    let lists = targets.map { ProjectSettingsValues.scripts(for: $0.project, in: projectSettings.settings[$0.environment.id] ?? [:]) }
    let scripts = lists.first ?? []
    let mixed = lists.dropFirst().contains { $0 != scripts }
    let lock = projectSettingStatus(key, targets: targets)
    let enabled = lock == nil && !projectSettings.saving
    if mixed {
      rows.item("Different actions across checkouts",
        "Narrow the selection above to one checkout to edit its list. Adding an action here adds it to every selected checkout.")
    } else if scripts.isEmpty {
      let empty = workspace.s.label("No actions configured.", -1, workspace.s.muted)
      rows.block(ProjectInsetLabel(empty), height: 37)
    } else {
      for script in scripts {
        let action = script.fields
        let name = action["name"]?.string ?? "Action"
        rows.item(name, action["command"]?.string ?? "", controls: [
          projectButton("Edit", enabled: enabled) { [weak self] in self?.editProjectAction(script, targets: targets) },
        ])
      }
    }
    let add = projectButton("Add", icon: "plus", enabled: enabled) { [weak self] in
      self?.editProjectAction(nil, targets: targets)
    }
    var controls: [NSView] = [add]
    if let target = targets.first, let project = target.project {
      let member = ProjectSettingsState.Member(environment: target.environment, project: project)
      let t3 = projectSettings.details[member.key]?["t3.json"]
      let imports = (t3?.fields["scripts"]?.elements ?? []).filter { file in
        !scripts.contains { current in
          current.fields["command"] == file.fields["command"] ||
            current.fields["name"]?.string?.lowercased() == file.fields["name"]?.string?.lowercased()
        }
      }
      if !imports.isEmpty {
        let picker = Choice("Import scripts", ["Import scripts"] + imports.compactMap { $0.fields["name"]?.string }, "Import scripts") {
          [weak self] value in
          guard let script = imports.first(where: { $0.fields["name"]?.string == value }) else { return }
          self?.importProjectAction(script, targets: targets)
        }
        picker.isEnabled = enabled
        controls.insert(picker, at: 0)
      }
      if t3 == .string("invalid") {
        rows.item("t3.json is invalid",
          "A t3.json exists in this checkout but fails to parse, so every action and icon it declares is ignored. Check the JSON syntax and icon values.")
      }
    }
    rows.item("Add action", environmentWide ? "Runs in each project's checkout or worktree, with an optional shortcut."
      : "Runs in this checkout or its worktree, with an optional shortcut.", image: ProjectLucideArtwork.image("plus", size: 13), controls: controls,
      status: lock, reset: environmentWide ? nil : settingSource("Actions", key, targets: targets))
  }

  private func projectActionBinding(_ id: String, environmentID: String) -> SettingsKeybindings.Target? {
    let command = "script.\(id).run"
    let rules = projectSettings.keybindings[environmentID]?.keybindings ?? workspace.sharedKeybindings?.keybindings ?? []
    return rules.last { $0.command == command && $0.whenAst == nil }?.target
  }

  private func removeUnusedProjectShortcut(_ id: String, target: ProjectSettingTarget,
    settings: [String: JSONValue], host: any ProjectSettingsHost
  ) async throws {
    guard !ProjectSettingsValues.actionIDs(projects: target.environment.shell.projects, in: settings).contains(id),
      let binding = projectActionBinding(id, environmentID: target.environment.id)
    else { return }
    _ = try await host.projectSettingsRequest("server.removeKeybinding", try JSONValue.encoded(binding).fields)
  }

  func importProjectAction(_ file: JSONValue, targets: [ProjectSettingTarget]) {
    let input = file.fields
    guard let name = input["name"]?.string, !name.isEmpty,
      let command = input["command"]?.string, !command.isEmpty else { return }
    let used = targets.flatMap {
      ProjectSettingsValues.actionIDs(projects: $0.environment.shell.projects,
        in: projectSettings.settings[$0.environment.id] ?? [:])
    }
    let id = ProjectSettingsValues.actionID(name, used: Set(used))
    var script: [String: JSONValue] = [
      "id": .string(id), "name": .string(name), "command": .string(command),
      "icon": input["icon"] ?? .string("play"), "runOnWorktreeCreate": input["runOnWorktreeCreate"] ?? .bool(false),
    ]
    if script["runOnWorktreeCreate"] == .bool(true), input["async"] == .bool(false) { script["async"] = .bool(false) }
    for flag in ["runOnSettle", "stopOnSettle"] where input[flag] == .bool(true) { script[flag] = .bool(true) }
    if let url = input["previewUrl"]?.string {
      script["previewUrl"] = .string(url)
      script["autoOpenPreview"] = input["autoOpenPreview"] ?? .bool(false)
    }
    saveProjectSetting("defaultProjectScripts", targets: targets, value: { target, settings in
      let current = ProjectSettingsValues.scripts(for: target.project, in: settings)
      return .array(ProjectSettingsValues.savingAction(script, in: current))
    })
  }

  func deleteProjectAction(_ id: String, targets: [ProjectSettingTarget]) {
    saveProjectSetting("defaultProjectScripts", targets: targets, value: { target, settings in
      .array(ProjectSettingsValues.scripts(for: target.project, in: settings).filter { $0.fields["id"]?.string != id })
    })
  }

  private func editProjectAction(_ script: JSONValue?, targets: [ProjectSettingTarget]) {
    guard let window else { return }
    let previous = script?.fields ?? [:]
    let id = previous["id"]?.string
    let sheet = ProjectSettingsSheet(id == nil ? "Add Action" : "Edit Action",
      "Actions are project-scoped commands you can run from the top bar or keybindings.", style: workspace.s)
    let name = sheet.field("Name", previous["name"]?.string ?? "")
    let icons = ["play", "test", "lint", "configure", "build", "debug"]
    let icon = sheet.choice("Icon", icons.map { $0.capitalized }, (previous["icon"]?.string ?? "play").capitalized)
    let existingBind = targets.first.flatMap { target in
      id.flatMap { projectActionBinding($0, environmentID: target.environment.id)?.key }
    }
    var binding = existingBind ?? ""
    let shortcut = ShortcutButton()
    shortcut.title = existingBind ?? "Press shortcut"
    shortcut.toolTip = shortcut.title
    shortcut.setAccessibilityLabel("Keybinding")
    shortcut.isBordered = false
    shortcut.paint(workspace.s.panel, 8, workspace.s.muted.withAlphaComponent(0.7))
    shortcut.heightAnchor.constraint(equalToConstant: 28).isActive = true
    shortcut.record = { [weak shortcut] value in
      if let value {
        let flags = NSEvent.ModifierFlags(rawValue: value.flags)
        let names: [(NSEvent.ModifierFlags, String)] = [
          (.command, "mod"), (.control, "ctrl"), (.option, "alt"), (.shift, "shift"),
        ]
        let key = value.key == " " ? "space" : value.key
        binding = (names.compactMap { flags.contains($0.0) ? $0.1 : nil } + [key]).joined(separator: "+")
      } else {
        binding = ""
      }
      shortcut?.toolTip = binding.isEmpty ? "Press shortcut" : binding
      return true
    }
    sheet.add("Keybinding", shortcut)
    let command = sheet.field("Command", previous["command"]?.string ?? "")
    let previewURL = sheet.field("Preview URL (optional)", previous["previewUrl"]?.string ?? "")
    let setup = sheet.check("Run automatically on worktree creation", previous["runOnWorktreeCreate"] == .bool(true))
    let wait = sheet.check("Wait for it to finish before the agent starts", previous["async"] == .bool(false))
    let settle = sheet.check("Run in the chat's worktree when the chat settles", previous["runOnSettle"] == .bool(true))
    let stop = sheet.check("Stop this action when the chat settles", previous["stopOnSettle"] == .bool(true))
    let preview = sheet.check("Open preview automatically when this action runs", previous["autoOpenPreview"] == .bool(true))
    if let id {
      sheet.action("Delete action", destructive: true) { [weak self, weak sheet] in
        guard let self, let sheet else { return }
        sheet.confirm("Delete action?", "This action cannot be undone.") {
          sheet.dismiss()
          self.deleteProjectAction(id, targets: targets)
        }
      }
    }
    sheet.present(on: window, submit: id == nil ? "Save action" : "Save changes") { [weak self] in
      guard let self else { return nil }
      let nameValue = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let commandValue = command.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !nameValue.isEmpty else { return "Name is required." }
      guard !commandValue.isEmpty else { return "Command is required." }
      if binding != existingBind ?? "" && targets.contains(where: { !$0.environment.permissions.contains("settings:write") }) {
        return "This connection cannot change keyboard shortcuts."
      }
      let used = targets.flatMap {
        ProjectSettingsValues.actionIDs(projects: $0.environment.shell.projects,
          in: self.projectSettings.settings[$0.environment.id] ?? [:])
      }
      let scriptID = id ?? ProjectSettingsValues.actionID(nameValue, used: Set(used))
      var saved: [String: JSONValue] = [
        "id": .string(scriptID), "name": .string(nameValue), "command": .string(commandValue),
        "icon": .string(icon.titleOfSelectedItem?.lowercased() ?? "play"),
        "runOnWorktreeCreate": .bool(setup.state == .on),
        "runOnSettle": .bool(settle.state == .on), "stopOnSettle": .bool(stop.state == .on),
      ]
      if setup.state == .on { saved["async"] = .bool(wait.state != .on) }
      if !previewURL.stringValue.isEmpty {
        saved["previewUrl"] = .string(previewURL.stringValue)
        saved["autoOpenPreview"] = .bool(preview.state == .on)
      }
      self.saveProjectSetting("defaultProjectScripts", targets: targets, value: { target, settings in
        let current = ProjectSettingsValues.scripts(for: target.project, in: settings)
        return .array(ProjectSettingsValues.savingAction(saved, in: current))
      }, afterSave: { target, host in
        let command = "script.\(scriptID).run"
        let old = self.projectActionBinding(scriptID, environmentID: target.environment.id)
        if binding.isEmpty, let old {
          _ = try await host.projectSettingsRequest("server.removeKeybinding", try JSONValue.encoded(old).fields)
        } else if !binding.isEmpty, old?.key != binding {
          var input: [String: JSONValue] = ["key": .string(binding), "command": .string(command)]
          if let old { input["replace"] = try JSONValue.encoded(old) }
          _ = try await host.projectSettingsRequest("server.upsertKeybinding", input)
        }
      })
      return nil
    }
  }
}

final class ProjectInsetLabel: Surface {
  let label: NSTextField
  init(_ label: NSTextField) { self.label = label; super.init(frame: .zero); addSubview(label) }
  required init?(coder: NSCoder) { fatalError() }
  override func layout() {
    super.layout()
    put(label, 16, max(0, (bounds.height - 21) / 2), bounds.width - 32, 21)
  }
}

extension Workspace {
  func newProjectChatDefaults(_ project: Project?) -> (model: FoxModel?, worktree: Bool) {
    let entry = project.map { ProjectSettingsValues.overrides($0.id, in: projectDefaults) } ?? [:]
    let legacy = projectDefaults["projectSettingsFolded"] != .bool(true)
    let inheritedModel = projectDefaults["defaultModelSelection"]
    let selected = entry["defaultModelSelection"] ?? (legacy ? project?.defaultModelSelection.flatMap {
      try? JSONValue.encoded($0)
    } : nil) ?? inheritedModel
    let mode = ProjectSettingsValues.workspaceMode(for: project, in: projectDefaults,
      file: project.flatMap { projectFiles[$0.id] })
    let model = selected?.decode(FoxModel.self)
    let valid = model.flatMap { candidate in
      providers.contains { $0.instanceId == candidate.instanceId && $0.models.contains { $0.slug == candidate.model } }
        ? candidate : nil
    }
    return (valid ?? defaultModel, mode == "worktree")
  }

  func loadWorkspaceDefault(for draft: Draft, project: Project?) {
    guard let project, connected, permissions.contains("filesystem:read"), project.path != scratchRoot,
      let host = server as? any ProjectSettingsHost else { return }
    let key = "defaultThreadEnvMode"
    let override = ProjectSettingsValues.overrides(project.id, in: projectDefaults)[key]?.string
    let legacy = projectDefaults["projectSettingsFolded"] != .bool(true) ? project.defaultThreadEnvMode : nil
    guard override == nil, legacy == nil, projectDefaults[key]?.string == nil else { return }
    Task { [weak self, weak draft] in
      guard let self else { return }
      let file = try? await host.projectSettingsRequest("projects.readFile", [
        "cwd": .string(project.path), "relativePath": .string("t3.json"), "allowMissing": .bool(true),
      ])
      if let contents = file?.fields["contents"]?.string {
        projectFiles[project.id] = (try? JSONDecoder().decode(JSONValue.self, from: Data(contents.utf8)))?.fields
      } else if file != nil { projectFiles[project.id] = nil }
      guard let draft, draft.newChat?.projectID == project.id, !draft.worktreeManuallyChosen,
        !draft.sending, draft.pendingFirstMessage == nil else { return }
      draft.newChat?.worktree = newProjectChatDefaults(project).worktree
      draft.visible?.refresh()
      owner?.scheduleSave()
    }
  }

  func projectActionsForWorkspace(_ project: Project) -> [JSONValue] {
    ProjectSettingsValues.scripts(for: project, in: projectDefaults)
  }

  func runProjectShortcut(_ command: String) -> Bool {
    guard command.hasPrefix("script."), command.hasSuffix(".run"), let project = chromeProject,
      let action = projectActionsForWorkspace(project).first(where: {
        $0.fields["id"]?.string == String(command.dropFirst(7).dropLast(4))
      })
    else { return false }
    runProjectAction(action)
    return true
  }

  func runProjectAction(_ action: JSONValue) {
    guard connected, permissions.contains("terminal:operate"), let chat = contextChat,
      let host = server as? any ProjectSettingsHost,
      let project = shell.projects.first(where: { $0.id == chat.projectID }),
      let command = action.fields["command"]?.string, !command.isEmpty
    else { return }
    let ref = TerminalRef(chatID: chat.id, terminalID: UUID().uuidString)
    let size = TerminalSize(cols: 90, rows: 28)
    Task { [weak self] in
      guard let self else { return }
      do {
        let cwd = await (server as? any ProjectReader)?.directory(chat.id) ?? project.path
        var environment: [String: JSONValue] = ["T3CODE_PROJECT_ROOT": .string(project.path)]
        if cwd != project.path { environment["T3CODE_WORKTREE_PATH"] = .string(cwd) }
        _ = try await host.projectSettingsRequest("terminal.open", [
          "threadId": .string(chat.id), "terminalId": .string(ref.terminalID), "cwd": .string(cwd),
          "cols": .number(Double(size.cols)), "rows": .number(Double(size.rows)),
          "stopOnSettle": action.fields["stopOnSettle"] ?? .bool(false), "env": .object(environment),
        ])
        let terminal = server.terminal(ref, size: size)
        try await terminal.write(Data((" " + command.replacingOccurrences(of: "\r?\n", with: "\r", options: .regularExpression) + "\r").utf8))
        guard contextChat?.id == chat.id else { return }
        let pane = Pane.terminal(chat.id, ref.terminalID)
        if leaves.count < 4 { showPanel(pane) }
        else { tabs.insert(.pane(pane)); displayTab(); focus(pane) }
        if action.fields["autoOpenPreview"] == .bool(true), let url = action.fields["previewUrl"]?.string,
          let browser = showBrowser() {
          browser.address.stringValue = url
          browser.loadPage()
        }
      } catch {
        report("Failed to run action: " + error.localizedDescription)
      }
    }
  }
}

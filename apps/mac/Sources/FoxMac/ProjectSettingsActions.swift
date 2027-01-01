import AppKit
import FoxKit

extension Settings {
  typealias ProjectSettingTarget = (environment: ProjectSettingsState.Target, project: Project?)

  private func connectedProjectSettingTargets(_ targets: [ProjectSettingTarget]) -> [ProjectSettingTarget] {
    targets.filter {
      $0.environment.host != nil && projectSettings.failures[$0.environment.id] == nil
    }
  }

  private func projectSettingStatus(_ key: String, targets: [ProjectSettingTarget]) -> String? {
    if !projectSettings.loaded { return "Loading…" }
    let connected = connectedProjectSettingTargets(targets)
    if connected.isEmpty {
      if targets.isEmpty { return "No available computer." }
      if let failure = targets.compactMap({ projectSettings.failures[$0.environment.id] })
        .first(where: { $0 != "Disconnected" }) { return failure }
      return "Reconnect the selected computer to change this setting."
    }
    for (environment, _) in connected {
      if let policy = projectSettings.policy[environment.id], policy.locks(key) {
        return "Managed by \(policy.organization)."
      }
      if !environment.permissions.contains("settings:write") {
        return "This connection cannot change computer settings."
      }
    }
    return nil
  }

  private func saveProjectSetting(_ key: String, targets: [ProjectSettingTarget],
    value: @escaping (ProjectSettingTarget, [String: JSONValue]) throws -> JSONValue?,
    with extra: [String: JSONValue] = [:], warning: String? = nil,
    afterSave: ((ProjectSettingTarget, any ProjectSettingsHost) async throws -> Void)? = nil,
    completion: ((String?) -> Void)? = nil
  ) {
    guard !projectSettings.saving else {
      completion?("Another settings change is being saved.")
      return
    }
    projectSettings.warning = warning
    if let status = projectSettingStatus(key, targets: targets) {
      completion?(status)
      redrawProjectSettings()
      return
    }
    let connected = connectedProjectSettingTargets(targets)
    projectOperation("Could not save settings", completion: completion) {
      for target in connected {
        guard let host = target.environment.host else { continue }
        let current = try await host.projectSettingsRequest("server.getSettings", [:]).fields
        let patch = SourceControlSettingsValues.patch(key, value: try value(target, current),
          projects: (target.project?.id).map { [ComputerID.local($0)] } ?? [], in: current, with: extra)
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

  private func projectProviderRoster(_ target: ProjectSettingTarget) -> [Provider] {
    let active = workspace.owner?.destination?.environmentID ?? "current"
    return projectSettings.providers[target.environment.id] ?? (target.environment.id == active ? workspace.providers : [])
  }

  func projectModel(_ target: ProjectSettingTarget, in settings: [String: JSONValue]) -> FoxModel? {
    let key = "defaultModelSelection"
    let override = target.project.flatMap { ProjectSettingsValues.overrides($0.id, in: settings)[key] }
    let legacy = settings["projectSettingsFolded"] != .bool(true) ? target.project?.defaultModelSelection : nil
    let configured = override?.decode(FoxModel.self) ?? (override == nil ? legacy ?? settings[key]?.decode(FoxModel.self) : nil)
    let providers = projectProviderRoster(target)
    let choices = ProjectSettingsValues.models(providers: providers, settings: settings, project: target.project?.id)
    if let configured, choices.contains(where: { $0.provider.instanceId == configured.instanceId && $0.model.slug == configured.model }) {
      return configured
    }
    let active = workspace.owner?.destination?.environmentID ?? "current"
    if target.environment.id == active, let model = workspace.defaultModel,
      choices.contains(where: { $0.provider.instanceId == model.instanceId && $0.model.slug == model.model }) {
      return model
    }
    return choices.first.map { FoxModel(instanceId: $0.provider.instanceId, model: $0.model.slug) }
  }

  func saveProjectModel(_ selection: FoxModel, driver: String?, targets: [ProjectSettingTarget],
    option: ModelSetting? = nil, copySelection: Bool = false
  ) {
    let connected = connectedProjectSettingTargets(targets)
    func allowsModel(_ target: ProjectSettingTarget, _ settings: [String: JSONValue]) -> Bool {
      ProjectSettingsValues.models(providers: projectProviderRoster(target), settings: settings,
        project: target.project?.id).contains { provider, model in
          provider.instanceId == selection.instanceId && (driver == nil || provider.driver == driver)
            && model.slug == selection.model
        }
    }
    let available = connected.filter { allowsModel($0, projectSettings.settings[$0.environment.id] ?? [:]) }
    let skipped = connected.filter { target in
      !available.contains { $0.environment.id == target.environment.id && $0.project?.id == target.project?.id }
    }.map { $0.environment.label }
    let names = skipped.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    let warning = names.isEmpty ? nil : "Model unavailable on \(names.joined(separator: ", ")). Kept the existing selection there."
    saveProjectSetting("defaultModelSelection", targets: available, value: { target, settings in
      guard allowsModel(target, settings) else {
        throw FoxClientError.rejected("Model unavailable on \(target.environment.label).")
      }
      if copySelection { return try? JSONValue.encoded(selection) }
      let previous = self.projectModel(target, in: settings)
      var options = previous?.instanceId == selection.instanceId && previous?.model == selection.model
        ? previous?.options : nil
      if let option {
        options = (options ?? []).filter { $0.id != option.id } + [option]
      }
      return try? JSONValue.encoded(FoxModel(instanceId: selection.instanceId, model: selection.model, options: options))
    }, warning: warning)
  }

  private func projectFile(_ target: ProjectSettingTarget) -> [String: JSONValue]? {
    guard let project = target.project else { return nil }
    let member = ProjectSettingsState.Member(environment: target.environment, project: project)
    return projectSettings.details[member.key]?["t3.json"]?.fields
  }

  private func projectSettingLayer(_ key: String, target: ProjectSettingTarget) -> (source: String, value: JSONValue?) {
    let settings = projectSettings.settings[target.environment.id] ?? [:]
    if let project = target.project {
      if let value = ProjectSettingsValues.overrides(project.id, in: settings)[key] { return ("Project override", value) }
      if settings["projectSettingsFolded"] != .bool(true) {
        let legacy: JSONValue?
        switch key {
        case "defaultModelSelection": legacy = project.defaultModelSelection.flatMap { try? JSONValue.encoded($0) }
        case "defaultThreadEnvMode": legacy = project.defaultThreadEnvMode.map(JSONValue.string)
        case "defaultProjectScripts": legacy = project.scripts.flatMap { $0.isEmpty ? nil : .array($0) }
        default: legacy = nil
        }
        if let legacy { return ("Project override", legacy) }
      }
    }
    if let value = settings[key], value != .null { return ("Computer default", value) }
    if key == "defaultThreadEnvMode", let value = projectFile(target)?[key] { return ("t3.json", value) }
    return ("Built-in default", nil)
  }

  private func settingReset(_ title: String, _ key: String, targets: [ProjectSettingTarget]) -> ActionButton? {
    let connected = connectedProjectSettingTargets(targets)
    let own = key == "defaultThreadEnvMode" && connected.contains { target in
      target.project.map { ProjectSettingsValues.overrides($0.id, in: projectSettings.settings[target.environment.id] ?? [:])[WorkPlace.own] != nil } == true
    }
    guard own || connected.contains(where: { projectSettingLayer(key, target: $0).source == "Project override" }),
      projectSettingStatus(key, targets: targets) == nil else { return nil }
    return projectReset("Reset \(title) to default", enabled: !projectSettings.saving) { [weak self] in
      self?.saveProjectSetting(key, targets: targets, value: { _, _ in nil }, with: own ? [WorkPlace.own: .null] : [:])
    }
  }

  private func settingSource(_ title: String, _ key: String, targets: [ProjectSettingTarget]) -> ActionButton {
    let menu = projectSettingSourceMenu(key, targets: targets)
    let source = menu.items.first?.title ?? "Setting source unavailable"
    let button = workspace.s.button("", "square.3.layers.3d") {}
    button.image = button.image?.withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    button.contentTintColor = workspace.s.muted
    button.setAccessibilityLabel(title + ", " + source)
    button.toolTip = source
    button.run = { [weak button] in
      guard let button else { return }
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.height), in: button)
    }
    return button
  }

  func projectSettingSourceMenu(_ key: String, targets: [ProjectSettingTarget]) -> NSMenu {
    let connected = connectedProjectSettingTargets(targets)
    let layers = connected.map { projectSettingLayer(key, target: $0) }
    let first = layers.first
    let mixed = layers.dropFirst().contains { $0.source != first?.source || $0.value != first?.value }
    let source = mixed ? "Different across folders" : first?.source ?? "Setting source unavailable"
    let menu = NSMenu()
    menu.appearance = workspace.appearance
    menu.addItem(withTitle: source, action: nil, keyEquivalent: "")
    if let target = connected.first {
      let settings = self.projectSettings.settings[target.environment.id] ?? [:]
      let environmentValue = settings[key]
      let fileValue = key == "defaultThreadEnvMode" ? self.projectFile(target)?[key] : nil
      let lines: [(String, JSONValue?)] = [
        ("Project override", first?.source == "Project override" ? first?.value : nil),
        ("Computer default", environmentValue == .null ? nil : environmentValue),
        ("t3.json", fileValue),
      ]
      for (layer, value) in lines {
        guard let value else { continue }
        let item = NSMenuItem(title: layer + " · " + self.projectSettingValueLabel(key, value), action: nil, keyEquivalent: "")
        item.state = first?.source == layer ? .on : .off
        menu.addItem(item)
      }
    }
    if mixed {
      for (target, layer) in zip(connected, layers) {
        let label = target.project.map { "\($0.path) · \(target.environment.label)" } ?? target.environment.label
        let value = self.projectSettingValueLabel(key, layer.value)
        let item = menu.addItem(withTitle: [label, layer.source, value].joined(separator: " · "),
          action: nil, keyEquivalent: "")
        if key != "defaultProjectScripts", layer.source == "Project override", let override = layer.value,
          self.projectSettingStatus(key, targets: targets) == nil, !self.projectSettings.saving {
          let actions = NSMenu()
          actions.appearance = workspace.appearance
          actions.chatAction("Apply to all") { [weak self] in
            guard let self else { return }
            if key == "defaultModelSelection", let model = override.decode(FoxModel.self) {
              self.saveProjectModel(model, driver: self.projectProviderRoster(target)
                .first { $0.instanceId == model.instanceId }?.driver, targets: connected, copySelection: true)
            } else {
              self.saveProjectSetting(key, targets: connected, value: { _, _ in override })
            }
          }
          item.submenu = actions
        }
      }
    }
    return menu
  }

  private func projectSettingValueLabel(_ key: String, _ value: JSONValue?) -> String {
    switch key {
    case "defaultModelSelection": value?.fields["model"]?.string ?? "Automatic"
    case "defaultThreadEnvMode": value?.string == "worktree" ? "New folder copy" : "Project folder"
    case "defaultProjectScripts":
      value?.elements.isEmpty == false
        ? value?.elements.compactMap { $0.fields["name"]?.string }.joined(separator: ", ") ?? ""
        : "No actions yet"
    default: ""
    }
  }

  func projectChatDefaults(_ rows: SettingsRows, members: [ProjectSettingsState.Member]) {
    rows.section("New chats", gapAfter: 28)
    let targets: [ProjectSettingTarget] = members.map { ($0.environment, $0.project) }
    let connected = connectedProjectSettingTargets(targets)
    guard let target = connected.first ?? targets.first else { return }
    let roster = projectProviderRoster(target)
    let models = ProjectSettingsValues.models(providers: roster,
      settings: projectSettings.settings[target.environment.id] ?? [:], project: target.project?.id)
    func model(_ target: ProjectSettingTarget) -> FoxModel? {
      projectModel(target, in: projectSettings.settings[target.environment.id] ?? [:])
    }
    let selection = model(target)
      ?? models.first.map { FoxModel(instanceId: $0.0.instanceId, model: $0.1.slug) }
    let selected = models.first { $0.0.instanceId == selection?.instanceId && $0.1.slug == selection?.model }
    let mixed = connected.dropFirst().contains { model($0) != model(target) }
    let key = "defaultModelSelection"
    let lock = projectSettingStatus(key, targets: targets)
    let enabled = lock == nil && !projectSettings.saving
    var modelControls: [NSView] = []
    if let selection {
      let label = mixed ? "Mixed" : selected?.1.name ?? selection.model
      let picker = projectButton(label, enabled: enabled) {}
      if workspace.s.dark {
        picker.paint(workspace.s.settingsControlFill, workspace.s.corner(13), workspace.s.settingsContrastEdge)
      }
      if let selected {
        picker.image = selected.0.icon(workspace.s, model: selection.model)
        picker.imagePosition = .imageLeading
        picker.settingsImageInsets = true
      }
      picker.setAccessibilityLabel("Default model")
      picker.run = { [weak self, weak picker] in
        guard let self, let picker else { return }
        let menu = NSMenu()
        menu.appearance = workspace.appearance
        for provider in roster where models.contains(where: { $0.provider.instanceId == provider.instanceId }) {
          let agent = NSMenuItem(title: provider.title, action: nil, keyEquivalent: "")
          agent.image = provider.icon(workspace.s)
          let options = NSMenu()
          options.addItem(withTitle: provider.title, action: nil, keyEquivalent: "")
          options.addItem(.separator())
          for (owner, model) in models where owner.instanceId == provider.instanceId {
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
        let traits = projectButton(label, icon: "speedometer", enabled: enabled) {}
        if workspace.s.dark {
          traits.paint(workspace.s.settingsControlFill, workspace.s.corner(13), workspace.s.settingsContrastEdge)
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
    if let reset = settingReset("Model", key, targets: targets) { modelControls.append(reset) }
    rows.item("Model", "Model for new chats in this project.", controls: modelControls,
      status: lock ?? (mixed ? "Defaults differ. Select one computer or choose a shared model to edit model options."
        : selection == nil ? "No providers available" : nil),
      reset: settingSource("Model", key, targets: targets))
    let workspaceKey = "defaultThreadEnvMode"
    let workspaceLock = projectSettingStatus(workspaceKey, targets: targets)
    let modes = Set((connected.isEmpty ? targets : connected).map { candidate in
      let settings = projectSettings.settings[candidate.environment.id] ?? [:]
      return WorkPlace(mode: ProjectSettingsValues.workspaceMode(for: candidate.project, in: settings, file: projectFile(candidate)),
        ownCopy: ProjectSettingsValues.effective(WorkPlace.own, project: candidate.project?.id, in: settings))
    })
    let places = WorkPlace.offered(connected.map { projectSettings.settings[$0.environment.id] ?? [:] })
    let mode = modes.count > 1 ? "Mixed" : (modes.first ?? .folder).title
    let workspacePicker = Choice("Default workspace", places.map(\.title), mode) { [weak self] value in
      guard let place = places.first(where: { $0.title == value }) else { return }
      self?.saveProjectSetting(workspaceKey, targets: targets, value: { _, _ in .string(place.mode) },
        with: places.contains(.copyWhenTaken) ? place.fields : [:])
    }
    if connected.isEmpty { workspacePicker.shownTitle = "Unavailable" }
    else if modes.count > 1 { workspacePicker.shownTitle = "Mixed" }
    workspacePicker.isEnabled = workspaceLock == nil && !projectSettings.saving
    var workspaceControls: [NSView] = [workspacePicker]
    if let reset = settingReset("Where a chat works", workspaceKey, targets: targets) { workspaceControls.append(reset) }
    rows.item("Where a chat works", "Where new chats in this project start.", controls: workspaceControls,
      status: workspaceLock, reset: settingSource("Where a chat works", workspaceKey, targets: targets))
  }

  func projectActions(_ rows: SettingsRows, targets: [ProjectSettingTarget]) {
    let environmentWide = targets.first?.project == nil
    let key = "defaultProjectScripts"
    rows.section(environmentWide ? "Default actions" : "Actions", gapAfter: environmentWide ? 48 : 25,
      subtitle: environmentWide ? "For every project on this computer that has no actions of its own." : nil)
    let connected = connectedProjectSettingTargets(targets)
    let lists = connected.map { ProjectSettingsValues.scripts(for: $0.project, in: projectSettings.settings[$0.environment.id] ?? [:]) }
    let scripts = lists.first ?? []
    let mixed = lists.dropFirst().contains { $0 != scripts }
    let lock = projectSettingStatus(key, targets: targets)
    let enabled = lock == nil && !projectSettings.saving
    if mixed {
      rows.item("Different actions across folders",
        "Narrow the selection above to one folder to edit its list. Adding an action here adds it to every selected folder.")
    } else if scripts.isEmpty {
      let empty = workspace.s.label(NativeStrings.text("No actions yet"), -1, workspace.s.muted)
      rows.block(ProjectInsetLabel(empty), height: 37)
    } else {
      for script in scripts {
        let action = script.fields
        let name = action["name"]?.string ?? "Action"
        let binding = connected.first.flatMap { target in
          action["id"]?.string.flatMap { projectActionBinding($0, environmentID: target.environment.id)?.key }
        }
        rows.block(ProjectActionEntry(workspace.s, action: action, shortcut: binding, enabled: enabled) { [weak self] in
          self?.editProjectAction(script, targets: connected)
        }, height: 57, target: name)
      }
    }
    let add = projectButton("Add", icon: "plus", enabled: enabled) { [weak self] in
      self?.editProjectAction(nil, targets: connected)
    }
    var controls: [NSView] = [add]
    if let target = connected.first, let project = target.project {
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
          "A t3.json exists in this folder but fails to parse, so every action and icon it declares is ignored. Check the JSON syntax and icon values.")
      }
    }
    if !environmentWide, let reset = settingReset("Actions", key, targets: targets) { controls.append(reset) }
    rows.item("Add action", environmentWide ? "Runs in each project's folder or its folder copy, with an optional shortcut."
      : "Runs in this folder or its folder copy, with an optional shortcut.", image: ProjectLucideArtwork.image("plus", size: 13), controls: controls,
      status: lock, reset: environmentWide ? nil : settingSource("Actions", key, targets: targets))
  }

  private func projectActionBinding(_ id: String, environmentID: String) -> SettingsKeybindings.Target? {
    let command = "script.\(id).run"
    let active = workspace.owner?.destination?.environmentID ?? "current"
    let rules = projectSettings.keybindings[environmentID]?.keybindings
      ?? (environmentID == active ? workspace.sharedKeybindings?.keybindings : nil) ?? []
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

  func deleteProjectAction(_ id: String, targets: [ProjectSettingTarget], completion: ((String?) -> Void)? = nil) {
    saveProjectSetting("defaultProjectScripts", targets: targets, value: { target, settings in
      .array(ProjectSettingsValues.scripts(for: target.project, in: settings).filter { $0.fields["id"]?.string != id })
    }, completion: completion)
  }

  private func editProjectAction(_ script: JSONValue?, targets: [ProjectSettingTarget]) {
    guard let window else { return }
    let previous = script?.fields ?? [:]
    let id = previous["id"]?.string
    var createdID: String?
    let sheet = ProjectSettingsSheet(id == nil ? "Add Action" : "Edit Action",
      "Actions are project-scoped commands you can run from the top bar or with a shortcut.", style: workspace.s)
    let name = sheet.field("Name", previous["name"]?.string ?? "")
    name.placeholderString = "Test"
    let icons = ["play", "test", "lint", "configure", "build", "debug"]
    let icon = sheet.choice("Icon", icons.map { $0.capitalized }, (previous["icon"]?.string ?? "play").capitalized)
    let existingBind = targets.first.flatMap { target in
      id.flatMap { projectActionBinding($0, environmentID: target.environment.id)?.key }
    }
    var binding = existingBind ?? ""
    let shortcut = ShortcutButton()
    shortcut.title = existingBind ?? "Press shortcut"
    shortcut.toolTip = shortcut.title
    shortcut.setAccessibilityLabel("Shortcut")
    shortcut.isBordered = false
    shortcut.paint(workspace.s.settingsControlFill, workspace.s.corner(8), workspace.s.settingsContrastEdge)
    shortcut.heightAnchor.constraint(equalToConstant: 28).isActive = true
    shortcut.captureActionShortcut = true
    shortcut.recordEvent = { [weak shortcut] event in
      if let event {
        guard let captured = ProjectActionShortcut.capture(event) else { return false }
        binding = captured
      } else {
        binding = ""
      }
      shortcut?.toolTip = binding.isEmpty ? "Press shortcut" : binding
      return true
    }
    sheet.add("Shortcut", shortcut)
    sheet.note("Press a shortcut. Use Backspace to clear. A shortcut applies to the whole computer. Projects using the same action share it.")
    let command = sheet.commandEditor(previous["command"]?.string ?? "")
    let previewURL = sheet.field("Preview URL (optional)", previous["previewUrl"]?.string ?? "")
    previewURL.placeholderString = "http://localhost:5173"
    sheet.note("Open this URL in the in-app preview when this action runs.")
    let setup = sheet.toggle("Run automatically on folder copy creation", previous["runOnWorktreeCreate"] == .bool(true))
    let wait = sheet.toggle("Wait for it to finish before the agent starts", previous["async"] == .bool(false))
    let settle = sheet.toggle("Run in the chat's folder copy when the chat is done", previous["runOnSettle"] == .bool(true))
    let stop = sheet.toggle("Stop this action when the chat is done", previous["stopOnSettle"] == .bool(true))
    let preview = sheet.toggle("Open preview automatically when this action runs", previous["autoOpenPreview"] == .bool(true))
    wait.isEnabled = setup.state == .on
    setup.change = { [weak setup, weak wait] in wait?.isEnabled = setup?.state == .on }
    preview.isEnabled = !previewURL.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    previewURL.pickerChange = { [weak preview] text in
      preview?.isEnabled = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    if let id {
      sheet.action("Delete action", destructive: true) { [weak self, weak sheet] in
        guard let self, let sheet else { return }
        sheet.confirm(said("Delete “%1$@”?", previous["name"]?.string ?? NativeStrings.text("Action")), "This cannot be undone.") {
          guard !sheet.isSaving else { return }
          sheet.beginSave()
          self.deleteProjectAction(id, targets: targets) { [weak sheet] error in sheet?.finishSave(error) }
        }
      }
    }
    sheet.present(on: window, submit: id == nil ? "Save action" : "Save changes", dismissOnSave: false) {
      [weak self, weak sheet] in
      guard let self, let sheet else { return nil }
      let nameValue = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let commandValue = command.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !nameValue.isEmpty else { return "Name is required." }
      guard !commandValue.isEmpty else { return "Command is required." }
      if binding != existingBind ?? "" && targets.contains(where: { !$0.environment.permissions.contains("settings:write") }) {
        return "This connection cannot change keyboard shortcuts."
      }
      let used = targets.flatMap {
        ProjectSettingsValues.actionIDs(projects: $0.environment.shell.projects,
          in: self.projectSettings.settings[$0.environment.id] ?? [:])
      }
      let scriptID = id ?? createdID ?? ProjectSettingsValues.actionID(nameValue, used: Set(used))
      createdID = scriptID
      let submittedBinding = id == nil || binding != existingBind ?? "" ? binding : nil
      sheet.beginSave()
      var saved: [String: JSONValue] = [
        "id": .string(scriptID), "name": .string(nameValue), "command": .string(commandValue),
        "icon": .string(icon.titleOfSelectedItem?.lowercased() ?? "play"),
        "runOnWorktreeCreate": .bool(setup.state == .on),
        "runOnSettle": .bool(settle.state == .on), "stopOnSettle": .bool(stop.state == .on),
      ]
      if setup.state == .on { saved["async"] = .bool(wait.state != .on) }
      let url = previewURL.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      if !url.isEmpty {
        saved["previewUrl"] = .string(url)
        saved["autoOpenPreview"] = .bool(preview.state == .on)
      }
      self.saveProjectAction(saved, binding: submittedBinding, targets: targets) { [weak sheet] error in
        sheet?.finishSave(error)
      }
      return nil
    }
  }

  func saveProjectAction(_ script: [String: JSONValue], binding: String?, targets: [ProjectSettingTarget],
    completion: @escaping (String?) -> Void
  ) {
    guard let scriptID = script["id"]?.string else { completion("Action ID is required."); return }
    saveProjectSetting("defaultProjectScripts", targets: targets, value: { target, settings in
      let current = ProjectSettingsValues.scripts(for: target.project, in: settings)
      return .array(ProjectSettingsValues.savingAction(script, in: current))
    }, afterSave: { target, host in
      guard let binding else { return }
      let command = "script.\(scriptID).run"
      let old = self.projectActionBinding(scriptID, environmentID: target.environment.id)
      let response: JSONValue
      if binding.isEmpty, let old {
        response = try await host.projectSettingsRequest("server.removeKeybinding", try JSONValue.encoded(old).fields)
      } else if !binding.isEmpty, old?.key != binding {
        var input: [String: JSONValue] = ["key": .string(binding), "command": .string(command)]
        if let old { input["replace"] = try JSONValue.encoded(old) }
        response = try await host.projectSettingsRequest("server.upsertKeybinding", input)
      } else {
        return
      }
      if let config = response.decode(SettingsKeybindings.self) {
        self.projectSettings.keybindings[target.environment.id] = config
        if target.environment.id == (self.workspace.owner?.destination?.environmentID ?? "current") {
          self.workspace.sharedKeybindings = config.fillingMetadata(from: self.workspace.sharedKeybindings)
        }
      }
    }, completion: completion)
  }

}

final class ProjectInsetLabel: Surface {
  let label: NSTextField
  init(_ label: NSTextField) { self.label = label; super.init(frame: .zero); addSubview(label) }
  required init?(coder: NSCoder) { fatalError() }
  override func layout() {
    super.layout()
    let width = max(1, bounds.width - 32)
    let size = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 500)) ?? .zero
    let height = max(21, ceil(size.height))
    put(label, 16, max(0, (bounds.height - height) / 2), width, height)
  }
}

extension Workspace {
  func newProjectChatDefaults(_ project: Project?, on computer: String? = nil) -> (
    model: FoxModel?, worktree: Bool, place: WorkPlace
  ) {
    let place = facts(for: project?.id ?? ComputerID.any(computer))
    let projectDefaults = place.projectDefaults
    let entry = project.map { ProjectSettingsValues.overrides($0.id, in: projectDefaults) } ?? [:]
    let legacy = projectDefaults["projectSettingsFolded"] != .bool(true)
    let inheritedModel = projectDefaults["defaultModelSelection"]
    let selected = entry["defaultModelSelection"] ?? (legacy ? project?.defaultModelSelection.flatMap {
      try? JSONValue.encoded($0)
    } : nil) ?? inheritedModel
    let mode = ProjectSettingsValues.workspaceMode(for: project, in: projectDefaults,
      file: project.flatMap { projectFiles[$0.id] })
    let models = ProjectSettingsValues.models(providers: place.providers, settings: projectDefaults, project: project?.id)
    let model = [selected?.decode(FoxModel.self), place.defaultModel(root.p)].compactMap { $0 }.first { candidate in
      models.contains { $0.provider.instanceId == candidate.instanceId && $0.model.slug == candidate.model }
    } ?? models.first.map { FoxModel(instanceId: $0.provider.instanceId, model: $0.model.slug) }
    let chosen = WorkPlace(mode: mode, ownCopy: entry[WorkPlace.own] ?? projectDefaults[WorkPlace.own])
    let taken = chosen == .copyWhenTaken && place.workspaceCapabilities?.resultHome == true
      && project.map { project in !isScratch(project) && shell.chats.contains {
        $0.projectID == project.id && $0.worktreePath == nil && ($0.status == .working || $0.activeRunID != nil)
      } } == true
    let start: WorkPlace = chosen == .copyWhenTaken && !taken ? .folder : chosen
    return (model, start != .folder, start)
  }

  /// The setting decides until the person does, so the folder is looked at again when another agent starts or ends there.
  func refreshStartPlace(of draft: Draft) {
    guard let choices = draft.newChat, !draft.worktreeManuallyChosen, !draft.sending, !draft.pendingLaunch, draft.pendingFirstMessage == nil,
      choices.branch == nil, choices.switchTo == nil, choices.worktreePath == nil, choices.selectedModels == nil, choices.raceAgents == nil,
      let project = shell.projects.first(where: { $0.id == choices.projectID }) else { return }
    let place = newProjectChatDefaults(project).place
    guard choices.worktree != (place != .folder) || (choices.includeChanges == true) != (place == .copyWhenTaken) else { return }
    draft.newChat?.start(place)
    draft.visible?.refresh()
    owner?.scheduleSave()
  }

  func loadWorkspaceDefault(for draft: Draft, project: Project?) {
    guard let project, facts(for: project.id).connected, facts(for: project.id).permissions.contains("filesystem:read"), !isScratch(project),
      let host = server(for: project.id) as? any ProjectSettingsHost else { return }
    let projectDefaults = facts(for: project.id).projectDefaults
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
        !draft.sending, !draft.pendingLaunch else { return }
      draft.newChat?.start(newProjectChatDefaults(project).place)
      draft.visible?.refresh()
      owner?.scheduleSave()
    }
  }

  func projectActionsForWorkspace(_ project: Project) -> [JSONValue] {
    ProjectSettingsValues.scripts(for: project, in: facts(for: project.id).projectDefaults)
  }

  func runProjectShortcut(_ command: String) -> Bool {
    guard command.hasPrefix("script."), command.hasSuffix(".run"),
      let chat = commandChat, let project = shell.projects.first(where: { $0.id == chat.projectID }),
      let action = projectActionsForWorkspace(project).first(where: {
        $0.fields["id"]?.string == String(command.dropFirst(7).dropLast(4))
      })
    else { return false }
    runProjectAction(action)
    return true
  }

  func runProjectAction(_ action: JSONValue) {
    guard let chat = commandChat, facts(for: chat.id).connected, facts(for: chat.id).permissions.contains("terminal:operate"),
      let server = commandServer(for: chat.id), let host = server as? any ProjectSettingsHost,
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
          "threadId": .string(ComputerID.local(chat.id)), "terminalId": .string(ref.terminalID), "cwd": .string(cwd),
          "cols": .number(Double(size.cols)), "rows": .number(Double(size.rows)),
          "stopOnSettle": action.fields["stopOnSettle"] ?? .bool(false), "env": .object(environment),
        ])
        let terminal = server.terminal(ref, size: size)
        try await terminal.write(Data((" " + command.replacingOccurrences(of: "\r?\n", with: "\r", options: .regularExpression) + "\r").utf8))
        guard selected?.chatID == chat.id else { return }
        let pane = Pane.terminal(chat.id, ref.terminalID)
        if leaves.count < Layout.limit { showPanel(pane) }
        else { tabs.insert(.pane(pane)); displayTab(); focus(pane) }
        if action.fields["autoOpenPreview"] == .bool(true), let url = action.fields["previewUrl"]?.string,
          let browser = showBrowser() {
          browser.address.stringValue = url
          browser.loadPage()
        }
      } catch {
        report("Failed to run action: " + error.localizedDescription, in: chat.id)
      }
    }
  }
}

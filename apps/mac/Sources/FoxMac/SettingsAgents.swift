#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Settings {
    func showAgents() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      guard workspace.live, let server = workspace.server as? RemoteServer else {
        agentCards(rows, setupRows: nil)
        return
      }
      agentCards(rows, setupRows: nil)
      hostTask = Task { [weak self, weak rows] in
        do {
          async let prefs = try? server.hostPreferences()
          async let instances = try? server.providerSettingsSummary()
          let preferences = await prefs
          let instanceSettings = await instances
          for try await snapshot in server.setupAgents() {
            guard let self, let rows, !Task.isCancelled else { return }
            agentCards(rows, setupRows: snapshot.map(SetupRow.init), statuses: snapshot, server: server,
              instanceSettings: instanceSettings)
            if let preferences {
              rows.section("Advanced")
              flag(rows, server, prefs: preferences, .autoUpdateProviders,
                "Automatically update provider CLIs",
                "Install newer provider CLIs when no agent is working. Needs provider update checks; pinned or manually installed CLIs are left alone.",
                icon: "arrow.clockwise")
            }
            revealSearchTarget(in: rows)
          }
        } catch {
          guard let self, let rows, !Task.isCancelled else { return }
          rows.section("Agent sign-in")
          rows.item(
            "Couldn’t load sign-in status", icon: "exclamationmark.circle",
            controls: [rows.action("Retry", for: "agents") { [weak self] in self?.render() }])
        }
      }
    }

    func manageSetup(_ row: SetupRow, github: GitHubSetup? = nil) {
      guard workspace.live, let owner = workspace.owner?.root,
        let server = workspace.server as? RemoteServer else { return }
      if let setup = owner.localSetup {
        setup.manage(row, github: github)
      } else {
        if remoteSetup == nil { remoteSetup = EngineSetup(owner, server: server, local: false) }
        remoteSetup?.manage(row, github: github)
      }
    }

    func agentCards(
      _ rows: SettingsRows, setupRows: [SetupRow]?, statuses: [SetupAgent] = [],
      server: RemoteServer? = nil,
      instanceSettings: RemoteServer.ProviderSettingsSummary? = nil
    ) {
      rows.clear()
      let providers = workspace.providers
      let entries = setupRows?.map { agent in
        ProviderRoster.Entry(
          id: agent.id, name: agent.title, driver: agent.driver, version: agent.version,
          status: agent.rosterStatus, ready: agent.auth == "authenticated" && agent.enabled)
      } ?? providers.map { provider in
        ProviderRoster.Entry(
          id: provider.instanceId, name: provider.title, driver: provider.driver, version: nil,
          status: provider.status?.capitalized ?? "Unknown", ready: provider.status == "ready")
      }
      let selected = entries.first { $0.id == selectedAgent }?.id ?? entries.first?.id
      providerRoster?.removeFromSuperview()
      let roster = ProviderRoster(workspace.s, entries: entries, selected: selected) { [weak self, weak rows] id in
        guard let self, let rows else { return }
        selectedAgent = id
        selectedAgentModel = nil
        agentCards(rows, setupRows: setupRows, statuses: statuses, server: server, instanceSettings: instanceSettings)
      }
      providerRoster = roster
      addSubview(roster)
      needsLayout = true

      rows.section("Providers")
      if let server = server ?? workspace.server as? RemoteServer {
        let add = rows.action("Add provider", for: "this environment") { [weak self, weak rows] in
          guard let self, let rows else { return }
          addProviderInstance(rows, server, drivers: Array(Set(statuses.map(\.driver))).sorted())
        }
        add.isEnabled = canWriteHostSettings("providers:manage") && !statuses.isEmpty
        let refresh = rows.action("Refresh", for: "providers") { [weak self] in
          Task { [weak self] in
            guard let self else { return }
            do {
              workspace.providers = try await server.settingsRefreshAgents()
              if page == .agents { render() }
            } catch { workspace.report("Couldn’t refresh providers.") }
          }
        }
        refresh.isEnabled = workspace.connected
        rows.item(setupRows == nil ? "Provider status" : "Checked just now", controls: [refresh, add])
      }
      guard let selected, let entry = entries.first(where: { $0.id == selected }) else {
        rows.item(
          workspace.connected ? "No providers reported" : "Connection required",
          workspace.connected ? "Provider details appear when the environment reports them."
            : "Connect to an environment to load its providers.")
        return
      }

      let icon = workspace.s.providerIcon(driver: entry.driver, name: entry.name)
      let agent = providers.first { $0.instanceId == selected }
      let setup = setupRows?.first { $0.id == selected }
      if let setup {
        let server = server ?? workspace.server as? RemoteServer
        let toggle = SettingsSwitch(
          "Enable " + setup.title, on: setup.enabled,
          enabled: server != nil && canWriteHostSettings("providers:manage")
        ) { [weak self, weak rows] enabled in
          guard let self, let rows, let server else { return }
          hostAction(rows) {
            try await server.configureSettingsProvider(setup.id, driver: setup.driver, enabled: enabled)
          }
        }
        rows.item(setup.title, [setup.rosterStatus, setup.version].compactMap { $0 }.joined(separator: " · "),
          image: icon, controls: [toggle])
        rows.section("Account")
        let account = rows.action(setup.actionTitle, for: setup.title) { [weak self] in
          self?.manageSetup(setup)
        }
        account.isEnabled = server != nil
        rows.item("Account", setup.rosterStatus, controls: [account])
        if let detail = setup.usageDescription {
          let allowed = instanceSettings?.providerInstances[setup.id]?.usageAccess == "allowed"
          rows.toggle(
            "Show in Usage", state: detail, on: allowed,
            enabled: instanceSettings != nil && canWriteHostSettings("providers:manage")
          ) { [weak self, weak rows] value in
            guard let self, let rows, let server else { return }
            hostAction(rows) {
              try await server.setProviderUsageAccess(setup.id, driver: setup.driver, allowed: value)
            }
          }
        }
        if let server, let status = statuses.first(where: { $0.id == setup.id }) {
          if status.versionAdvisory?.canUpdate == true {
            let update = rows.action("Update", for: setup.title) { [weak self, weak rows] in
              guard let self, let rows else { return }
              hostAction(rows) { try await server.updateSettingsProvider(status) }
            }
            update.isEnabled = canWriteHostSettings("providers:manage")
            rows.item("Version", setup.version ?? "", controls: [update])
          }
          let fields = launchFields(for: setup.driver)
          if !fields.isEmpty {
            rows.section("Launch settings")
            let edit = rows.action("Edit", for: "launch settings") { [weak self, weak rows] in
              guard let self, let rows else { return }
              editProviderLaunchFields(rows, server, agent: setup, fields: fields)
            }
            edit.isEnabled = canWriteHostSettings("providers:manage")
            for (index, field) in fields.enumerated() {
              rows.item(field.title, instanceSettings?.providerInstances[setup.id]?.config?[field.key] ?? "",
                controls: index == 0 ? [edit] : [])
            }
          }
          if instanceSettings?.providerInstances[setup.id] != nil {
            let label = setup.id == setup.driver ? "Reset provider" : "Remove provider"
            let remove = rows.action(label, for: setup.title, destructive: true) { [weak self, weak rows] in
              guard let self, let rows else { return }
              confirm(label + "?", message: setup.title, action: label) {
                self.hostAction(rows) { try await server.removeSettingsProvider(setup.id) }
              }
            }
            remove.isEnabled = canWriteHostSettings("providers:manage")
            rows.item(setup.id == setup.driver ? "Reset instance" : "Remove instance", controls: [remove])
          }
        }
      } else {
        rows.item(entry.name, entry.status, image: icon)
      }
      rows.section("Models")
      guard let agent else {
        rows.item("No models available")
        return
      }
      let models = agent.models
      let preferred = selectedAgentModel ?? workspace.p.agentModels?[agent.instanceId]
      guard let model = models.first(where: { $0.slug == preferred }) ?? models.first else {
        rows.text("This agent has no models available.")
        return
      }
      let modelTitles = distinctDisplayNames(models.map(\.settingsName))
      let modelIndex = models.firstIndex { $0.slug == model.slug } ?? 0
      let modelPicker = Choice("Model to configure", modelTitles, modelTitles[modelIndex]) { [weak self] title in
          guard let self, let index = modelTitles.firstIndex(of: title) else { return }
          selectedAgentModel = models[index].slug
          render()
        }
      for (item, model) in zip(modelPicker.itemArray, models) {
        item.image = agent.icon(workspace.s, model: model.slug)
      }
      rows.picker("Model", modelPicker)
      let saved = workspace.p.settingOptions(agent: agent.instanceId, model: model.slug)
      if model.options.isEmpty { rows.text("This model has no additional options.") }
      for option in model.options {
        let choices: [(String, ModelValue)] =
          option.type == "boolean"
          ? [("On", .toggle(true)), ("Off", .toggle(false))]
          : (option.options ?? []).map { ($0.label, .choice($0.id)) }
        guard !choices.isEmpty else { continue }
        let current = saved?.first { $0.id == option.id }?.value ?? option.currentValue
        let title = choices.first { $0.1 == current }?.0 ?? "Default"
        rows.picker(
          option.label,
          Choice(option.label, ["Default"] + choices.map { $0.0 }, title) {
            [weak self] label in
            self?.change { p in
              var byAgent = p.agentOptions ?? [:]
              var byModel = byAgent[agent.instanceId] ?? [:]
              var options = (byModel[model.slug] ?? []).filter { $0.id != option.id }
              if let selected = choices.first(where: { $0.0 == label })?.1 {
                options.append(ModelSetting(option.id, selected))
              }
              byModel[model.slug] = options.isEmpty ? nil : options
              byAgent[agent.instanceId] = byModel.isEmpty ? nil : byModel
              p.agentOptions = byAgent
            }
          })
      }
    }

    private func launchFields(for driver: String) -> [(key: String, title: String)] {
      switch driver {
      case "codex":
        [("binaryPath", "Command"), ("homePath", "Config folder"),
          ("shadowHomePath", "Account folder"), ("launchArgs", "Launch arguments")]
      case "claudeAgent":
        [("binaryPath", "Command"), ("homePath", "Config folder"), ("launchArgs", "Launch arguments")]
      case "pi":
        [("binaryPath", "Command"), ("launchArgs", "Launch arguments")]
      case "opencode", "muse":
        [("binaryPath", "Command")]
      default: []
      }
    }

    private func editProviderLaunchFields(
      _ rows: SettingsRows, _ server: RemoteServer, agent: SetupRow, fields: [(key: String, title: String)]
    ) {
      guard let window else { return }
      let generation = hostGeneration
      Task { [weak self, weak rows] in
        do {
          let values = try await server.providerLaunchFields(agent.id)
          guard let self, let rows, generation == hostGeneration, window.isVisible else { return }
          let form = SettingsForm(title: agent.title + " launch settings")
          let inputs = fields.map { ($0.key, form.field($0.title, value: values[$0.key] ?? "")) }
          form.note("Leave a field empty to use the provider’s default.")
          form.present(on: window) { [weak self, weak rows] in
            guard let self, let rows else { return nil }
            let values = Dictionary(uniqueKeysWithValues: inputs.map {
              ($0.0, $0.1.stringValue.trimmingCharacters(in: .whitespacesAndNewlines))
            })
            hostAction(rows) { try await server.updateProviderLaunchFields(agent.id, driver: agent.driver, values: values) }
            return nil
          }
        } catch { self?.workspace.report("Couldn’t load launch settings.") }
      }
    }

    private func addProviderInstance(_ rows: SettingsRows, _ server: RemoteServer, drivers: [String]) {
      guard let window, let first = drivers.first else { return }
      let form = SettingsForm(title: "Add provider", verb: "Add")
      let driver = Choice("Provider", drivers, first) { _ in }
      form.add("Provider", driver, height: 26)
      let name = form.field("Name")
      form.present(on: window) { [weak self, weak rows] in
        guard let self, let rows, let kind = driver.titleOfSelectedItem else { return nil }
        let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...100).contains(title.count) else { return "Enter a name of up to 100 characters." }
        let id = "provider-" + UUID().uuidString.lowercased()
        hostAction(rows) { try await server.createSettingsProvider(id, driver: kind, name: title) }
        return nil
      }
    }
  }

  func distinctDisplayNames(_ names: [String]) -> [String] {
    var used = Set<String>()
    return names.map { name in
      var title = name
      var index = 2
      while !used.insert(title).inserted {
        title = "\(name) (\(index))"
        index += 1
      }
      return title
    }
  }

  extension Provider.Model {
    var settingsName: String { name == "multi-turn" ? "Multi turn" : name }
  }

  extension Provider {
    var settingsName: String {
      instanceId == "devReplay" && (displayName == nil || displayName == instanceId)
        ? "Replay" : title
    }
  }

  private extension SetupRow {
    var usageDescription: String? {
      switch driver {
      case "claudeAgent", "grok", "antigravity":
        "Counts its session history, and uses its sign-in to check limits."
      case "opencode": "Counts its usage history, and uses its Go key to check limits."
      case "cursor": "Gets your usage and limits from Grok Build."
      case "codex", "pi", "muse", "githubCopilot": "Counts its session history on your Usage page."
      default: nil
      }
    }

    var rosterStatus: String {
      if !enabled { return "Off" }
      if !found { return "Not installed" }
      return switch auth {
      case "authenticated": "Signed in"
      case "unauthenticated": "Signed out"
      default: "Unknown"
      }
    }
  }

  final class ProviderRoster: NSScrollView {
    struct Entry {
      let id, name, driver: String
      let version: String?
      let status: String
      let ready: Bool
    }

    private let body = Surface()
    private var buttons: [ActionButton] = []

    init(_ style: Style, entries: [Entry], selected: String?, choose: @escaping (String) -> Void) {
      super.init(frame: .zero)
      documentView = body
      drawsBackground = false
      hasVerticalScroller = true
      autohidesScrollers = true
      paint(style.panel, 8, style.line)
      setAccessibilityLabel("Providers")
      for entry in entries {
        let button = style.button("", nil) { choose(entry.id) }
        button.isBordered = false
        button.setAccessibilityLabel([entry.name, entry.version, entry.status].compactMap { $0 }.joined(separator: ", "))
        button.setAccessibilitySelected(entry.id == selected)
        button.paint(entry.id == selected ? style.sidebarSelected : .clear, 6)
        let logo = NSImageView(image: style.providerIcon(driver: entry.driver, name: entry.name))
        logo.imageScaling = .scaleProportionallyDown
        button.put(logo, 10, 11, 18, 18)
        let name = [entry.name, entry.version].compactMap { $0 }.joined(separator: "  ")
        let title = style.label(name, -2, style.text, .medium)
        title.lineBreakMode = .byTruncatingTail
        button.put(title, 36, 4, 152, 19)
        let dot = Surface()
        dot.paint(entry.ready ? style.green : style.muted, 2)
        button.put(dot, 36, 28, 5, 5)
        button.put(style.label(entry.status, -3, style.muted), 46, 21, 138, 17)
        buttons.append(button)
      }
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
      super.layout()
      let width = contentSize.width
      for (index, button) in buttons.enumerated() {
        body.put(button, 4, 4 + CGFloat(index) * 49, width - 8, 44)
      }
      body.setFrameSize(NSSize(width: width, height: max(contentSize.height, CGFloat(buttons.count) * 49 + 8)))
    }
  }
#endif

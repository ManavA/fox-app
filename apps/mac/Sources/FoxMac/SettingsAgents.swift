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
          let preferences = await prefs
          for try await snapshot in server.setupAgents() {
            guard let self, let rows, !Task.isCancelled else { return }
            agentCards(rows, setupRows: snapshot.map(SetupRow.init), statuses: snapshot)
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
      _ rows: SettingsRows, setupRows: [SetupRow]?, statuses: [SetupAgent] = []
    ) {
      rows.clear()
      let providers = workspace.providers
      rows.section("Providers")
      if let setupRows {
        if let server = workspace.server as? RemoteServer {
          let add = rows.action("Add provider", for: "this environment") { [weak self, weak rows] in
            guard let self, let rows else { return }
            addProviderInstance(rows, server, drivers: Array(Set(statuses.map(\.driver))).sorted())
          }
          add.isEnabled = canWriteHostSettings("providers:manage") && !statuses.isEmpty
          rows.item("Provider instances", icon: "plus.circle", controls: [add])
        }
        for agent in setupRows {
          let action = rows.action(agent.actionTitle, for: agent.title) { [weak self] in
            self?.manageSetup(agent)
          }
          var actions: [NSView] = [action]
          if let server = workspace.server as? RemoteServer,
            let status = statuses.first(where: { $0.id == agent.id }) {
            let toggle = SettingsSwitch("Enable " + agent.title, on: status.enabled,
              enabled: canWriteHostSettings("providers:manage")) { [weak self, weak rows] enabled in
              guard let self, let rows else { return }
              hostAction(rows) {
                try await server.configureSettingsProvider(agent.id, driver: agent.driver, enabled: enabled)
              }
            }
            actions.append(toggle)
            if status.versionAdvisory?.canUpdate == true {
              let update = rows.action("Update", for: agent.title) { [weak self, weak rows] in
                guard let self, let rows else { return }
                hostAction(rows) { try await server.updateSettingsProvider(status) }
              }
              update.isEnabled = canWriteHostSettings("providers:manage")
              actions.insert(update, at: 0)
            }
            let fields = launchFields(for: agent.driver)
            if !fields.isEmpty {
              let edit = rows.action("Launch settings", for: agent.title) { [weak self, weak rows] in
                guard let self, let rows else { return }
                editProviderLaunchFields(rows, server, agent: agent, fields: fields)
              }
              edit.isEnabled = canWriteHostSettings("providers:manage")
              actions.insert(edit, at: 0)
            }
          }
          rows.item(
            agent.title, agent.status, icon: agent.symbol,
            image: providers.first { $0.instanceId == agent.id }?.icon(workspace.s)
              ?? workspace.s.providerIcon(driver: agent.driver, name: agent.title),
            controls: actions)
        }
      } else {
        for provider in providers {
          rows.item(
            provider.settingsName, provider.status?.capitalized ?? "Unknown",
            icon: "person.crop.circle", image: provider.icon(workspace.s))
        }
      }
      if let server = workspace.server as? RemoteServer, workspace.live {
        let refresh = rows.action("Refresh", for: "agents") { [weak self] in
          Task { [weak self] in
            guard let self else { return }
            do {
              workspace.providers = try await server.settingsRefreshAgents()
              if page == .agents { render() }
            } catch { workspace.report("Couldn’t refresh agents.") }
          }
        }
        rows.item("Refresh provider status", icon: "heart.text.square",
          controls: [refresh])
      }
      guard
        let agent = providers.first(where: { $0.instanceId == selectedAgent }) ?? providers.first
      else {
        rows.item("No models reported", "Connect to an environment with an agent configured.",
          icon: "cpu")
        return
      }

      let agentTitles = distinctDisplayNames(providers.map(\.settingsName))
      let agentIndex = providers.firstIndex { $0.instanceId == agent.instanceId } ?? 0
      rows.text("Model options", heading: true)
      let agentPicker = Choice("Agent to configure", agentTitles, agentTitles[agentIndex]) { [weak self] title in
          guard let self, let index = agentTitles.firstIndex(of: title) else { return }
          selectedAgent = providers[index].instanceId
          selectedAgentModel = nil
          render()
        }
      for (item, provider) in zip(agentPicker.itemArray, providers) {
        item.image = provider.icon(workspace.s)
      }
      rows.picker("Agent", agentPicker)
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
#endif

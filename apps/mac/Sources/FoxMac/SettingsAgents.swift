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
          for try await snapshot in server.setupAgents() {
            guard let self, let rows, !Task.isCancelled else { return }
            agentCards(rows, setupRows: snapshot.map(SetupRow.init))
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
      _ rows: SettingsRows, setupRows: [SetupRow]?
    ) {
      rows.clear()
      let providers = workspace.providers
      rows.section("Sign-in")
      if let setupRows {
        for agent in setupRows {
          let action = rows.action(agent.actionTitle, for: agent.title) { [weak self] in
            self?.manageSetup(agent)
          }
          rows.item(
            agent.title, agent.status, icon: agent.symbol,
            image: providers.first { $0.instanceId == agent.id }?.icon(workspace.s)
              ?? workspace.s.providerIcon(driver: agent.driver, name: agent.title),
            controls: [action])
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
        rows.item("Agent health", "Check the current status of agents.", icon: "heart.text.square",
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

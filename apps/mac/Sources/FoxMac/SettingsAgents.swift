#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Settings {
    func showAgents() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      let providers = workspace.providers
      rows.section("Installed agents")
      let refresh = (workspace.server as? RemoteServer).map { server in
        rows.action("Refresh", for: "agents") { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) {
            self.workspace.providers = try await server.settingsRefreshAgents()
          }
        }
      }
      guard
        let agent = providers.first(where: { $0.instanceId == selectedAgent }) ?? providers.first
      else {
        rows.item(
          "No agents reported", "Connect to an environment to see its agents.",
          icon: "person.crop.circle", controls: refresh.map { [$0] } ?? [])
        return
      }
      for provider in providers {
        let status = provider.status?.capitalized ?? "Unknown"
        rows.item(provider.settingsName, status, icon: "person.crop.circle", image: provider.icon)
      }
      if let refresh {
        rows.item(
          "Agent health", "Check the current status of installed agents.",
          icon: "heart.text.square",
          controls: [refresh])
      }

      let agentTitles = distinctDisplayNames(providers.map(\.settingsName))
      let agentIndex = providers.firstIndex { $0.instanceId == agent.instanceId } ?? 0
      rows.text("Model options", heading: true)
      rows.picker(
        "Agent",
        Choice("Agent to configure", agentTitles, agentTitles[agentIndex]) { [weak self] title in
          guard let self, let index = agentTitles.firstIndex(of: title) else { return }
          selectedAgent = providers[index].instanceId
          selectedAgentModel = nil
          render()
        })
      let models = agent.models
      let preferred = selectedAgentModel ?? workspace.p.agentModels?[agent.instanceId]
      guard let model = models.first(where: { $0.slug == preferred }) ?? models.first else {
        rows.text("This agent has no models available.")
        return
      }
      let modelTitles = distinctDisplayNames(models.map(\.settingsName))
      let modelIndex = models.firstIndex { $0.slug == model.slug } ?? 0
      rows.picker(
        "Model",
        Choice("Model to configure", modelTitles, modelTitles[modelIndex]) { [weak self] title in
          guard let self, let index = modelTitles.firstIndex(of: title) else { return }
          selectedAgentModel = models[index].slug
          render()
        })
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

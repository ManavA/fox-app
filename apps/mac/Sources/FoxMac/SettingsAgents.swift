#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Settings {
    func showAgents() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      let providers = workspace.providers
      guard
        let agent = providers.first(where: { $0.instanceId == selectedAgent }) ?? providers.first
      else {
        rows.text("No agents reported. Check the environment connection.")
        return
      }
      rows.text("Installed agents", heading: true)
      for provider in providers {
        let status = provider.status?.capitalized ?? "Unknown"
        rows.text(provider.title + " · " + status)
      }

      let agentTitles = providers.map { provider in
        providers.filter { $0.title == provider.title }.count == 1
          ? provider.title : provider.title + " (" + provider.instanceId + ")"
      }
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
      let modelTitles = models.map { item in
        models.filter { $0.name == item.name }.count == 1
          ? item.name : item.name + " (" + item.slug + ")"
      }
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
      if let server = workspace.server as? RemoteServer {
        rows.button("Refresh agents") { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) {
            self.workspace.providers = try await server.settingsRefreshAgents()
          }
        }
      }
    }
  }
#endif

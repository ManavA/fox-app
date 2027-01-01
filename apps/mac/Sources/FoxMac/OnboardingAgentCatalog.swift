#if !FOX_STORE
  import FoxKit
  import SwiftUI

  enum OnboardingAgentCatalog: String, Identifiable {
    case openrouter, deepseek, opencode, registry

    var id: String { rawValue }
    @MainActor var title: String { self == .opencode ? NativeStrings.text("OpenCode models") : name }
    var name: String {
      switch self {
      case .openrouter: "OpenRouter"
      case .deepseek: "DeepSeek"
      case .opencode: "OpenCode"
      case .registry: "ACP Registry"
      }
    }
    var keyPage: String? {
      switch self {
      case .openrouter: "https://openrouter.ai/settings/keys"
      case .deepseek: "https://platform.deepseek.com/api_keys"
      case .opencode: "https://opencode.ai/docs/console/api/#personal-api-keys"
      case .registry: nil
      }
    }
    var creditPage: String? {
      switch self {
      case .openrouter: "https://openrouter.ai/settings/credits"
      case .deepseek: "https://platform.deepseek.com/top_up"
      case .opencode: "https://opencode.ai/console/billing"
      case .registry: nil
      }
    }
  }

  /// What is picked after a key was checked.
  struct VendorChoice: Equatable {
    var plan: String?
    var models: [String]

    init(plan: String?, models: [String]) {
      self.plan = plan
      self.models = models
    }

    /// A saved plan that the key no longer has is not replaced without the person.
    init(_ checked: OnboardingVendor, saved: SavedVendor?) {
      if let plan = saved?.plan, checked.plan != plan {
        self.init(plan: nil, models: [])
        return
      }
      let plan = checked.plan ?? checked.plans?.first?.plan
      let offered = Self.offered(checked, plan: plan, first: []).map(\.slug)
      let kept = (saved?.models ?? []).filter(offered.contains)
      self.init(plan: plan, models: !kept.isEmpty ? kept : saved == nil ? Array(offered.prefix(1)) : [])
    }

    static func offered(_ checked: OnboardingVendor, plan: String?, first: [String]) -> [OnboardingVendor.Model] {
      let plans = checked.plans ?? []
      let models = plans.isEmpty ? checked.models : plans.first { $0.plan == plan }?.models ?? []
      return models.filter { first.contains($0.slug) } + models.filter { !first.contains($0.slug) }
    }
  }

  struct OnboardingAgentCatalogSheet: View {
    let catalog: OnboardingAgentCatalog
    let server: RemoteServer?
    let saved: SavedVendor?
    let close: () -> Void
    @State private var key = ""
    @State private var query = ""
    @State private var plan: String?
    @State private var checked: OnboardingVendor?
    @State private var models = [String]()
    @State private var registry = [OnboardingRegistryAgent]()
    @State private var selectedAgent: OnboardingRegistryAgent?
    @State private var problem: String?
    @State private var operation: Task<Void, Never>?

    init(catalog: OnboardingAgentCatalog, server: RemoteServer?, saved: SavedVendor? = nil, checked: OnboardingVendor? = nil,
      close: @escaping () -> Void) {
      (self.catalog, self.server, self.saved, self.close) = (catalog, server, saved, close)
      guard let checked else { return }
      let choice = VendorChoice(checked, saved: saved)
      _checked = State(initialValue: checked)
      _plan = State(initialValue: choice.plan)
      _models = State(initialValue: choice.models)
    }

    var body: some View {
      VStack(alignment: .leading, spacing: 14) {
        Text(catalog.title).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
        if catalog == .registry { registryBody } else { vendorBody }
        if saved != nil { Text(NativeStrings.text(AgentSignInWords.savingStops)).foregroundStyle(.secondary) }
        if let problem { SignInProblem(text: problem) }
        HStack {
          if operation != nil { ProgressView().controlSize(.small).accessibilityLabel("Working") }
          Spacer()
          Button(NativeStrings.text("Cancel"), action: close).keyboardShortcut(.cancelAction)
          if catalog == .registry, let selectedAgent {
            Button("Add \(selectedAgent.name)") {
              work("Couldn’t add this registry agent.") { server in
                try await server.addOnboardingRegistryAgent(selectedAgent)
                if !Task.isCancelled { close() }
              }
            }
            .disabled(operation != nil || server == nil)
            .keyboardShortcut(.defaultAction)
          } else if catalog != .registry {
            Button(NativeStrings.text(checked == nil ? "Continue" : saved == nil ? "Add models" : "Save")) {
              if checked == nil { checkKey() } else { save() }
            }
            .disabled(server == nil || operation != nil || (checked == nil ? key.isEmpty && saved == nil : models.isEmpty))
            .keyboardShortcut(.defaultAction)
          }
        }
      }
      .padding(24)
      .frame(width: 490)
      .task {
        if catalog == .registry { search() }
      }
      .onDisappear {
        operation?.cancel()
        key = ""
      }
    }

    @ViewBuilder private var registryBody: some View {
      Text("Find an agent in the Agent Client Protocol registry. Fox prepares it on the connected computer.")
        .foregroundStyle(.secondary)
      HStack {
        LiteralSearchBox("Search agents…", text: $query, submit: search)
        Button("Search", action: search).disabled(operation != nil)
      }
      if let selectedAgent {
        Text(selectedAgent.name).font(.headline)
        Text(selectedAgent.description)
        Text("\(selectedAgent.version) · \(selectedAgent.distribution) · \(selectedAgent.integrity)")
          .foregroundStyle(.secondary)
        Button("Back to agents") { self.selectedAgent = nil }
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 8) {
            ForEach(registry) { agent in
              Button { selectedAgent = agent } label: {
                VStack(alignment: .leading, spacing: 3) {
                  Text(agent.name).fontWeight(.medium)
                  Text(agent.description).lineLimit(2).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
            }
          }
        }
        .frame(height: 210)
      }
    }

    @ViewBuilder private var vendorBody: some View {
      if let checked {
        if checked.status == "noCredit" {
          Text(NativeStrings.text("The key works, but this account has no credit. Chats get no answer until you add some."))
            .fixedSize(horizontal: false, vertical: true)
          link("Add credit", catalog.creditPage)
        }
        Text(NativeStrings.text("Choose the models you want to use in Fox.")).foregroundStyle(.secondary)
        if let plans = checked.plans, plans.count > 1 || !plans.isEmpty && plan == nil {
          Picker(NativeStrings.text("Plan"), selection: SwiftUI.Binding(get: { plan }, set: { picked in
            plan = picked
            models = VendorChoice.offered(checked, plan: picked, first: []).prefix(1).map(\.slug)
          })) {
            ForEach(plans, id: \.plan) { plan in
              Text(NativeStrings.text(plan.plan == "go" ? "Go subscription" : "Pay as you go")).tag(Optional(plan.plan))
            }
          }
          .pickerStyle(.radioGroup)
        }
        let available = VendorChoice.offered(checked, plan: plan, first: saved?.models ?? [])
        if let saved, !saved.models.isEmpty, plan == saved.plan, !available.contains(where: { saved.models.contains($0.slug) }) {
          Text(NativeStrings.text(AgentSignInWords.lostModels)).fixedSize(horizontal: false, vertical: true)
        }
        LiteralSearchBox(NativeStrings.text("Search models…"), text: $query)
        ScrollView {
          VStack(alignment: .leading, spacing: 8) {
            ForEach(available.filter { query.isEmpty || $0.name.localizedStandardContains(query) }) { model in
              Toggle(model.name, isOn: SwiftUI.Binding(get: { models.contains(model.slug) }, set: { selected in
                if selected { models.append(model.slug) }
                else { models.removeAll { $0 == model.slug } }
              }))
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(height: 210)
        Button(NativeStrings.text("Change key")) { self.checked = nil; models.removeAll(); query = "" }
      } else {
        Text(said(saved == nil ? "Use your own API key to connect %1$@ on this computer." : AgentSignInWords.changeVendor, catalog.name))
          .foregroundStyle(.secondary)
        SecureField(NativeStrings.text("API key"), text: $key,
          prompt: Text(NativeStrings.text(saved == nil ? "API key" : "Leave empty to keep the saved key")))
        link("Get a key", catalog.keyPage)
      }
    }

    @ViewBuilder private func link(_ title: String, _ page: String?) -> some View {
      if let page = AgentSetupModel.webPage(page) { Button(NativeStrings.text(title)) { Outside.open(page) }.buttonStyle(.link) }
    }

    private func work(_ failure: String, run: @escaping @MainActor (RemoteServer) async throws -> Void) {
      guard let server, operation == nil else { return }
      problem = nil
      operation = Task {
        defer { operation = nil }
        do { try await run(server) }
        catch { if !Task.isCancelled { problem = failure } }
      }
    }

    private func search() {
      work("Couldn’t load the registry. Try again.") { server in
        let agents = try await server.searchOnboardingRegistry(query)
        try Task.checkCancellation()
        registry = agents
        if agents.isEmpty { problem = "No matching agents." }
      }
    }

    private func checkKey() {
      key = key.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !key.isEmpty || saved != nil else { return }
      work("Couldn’t check the API key. Try again.") { server in
        let result = try await server.checkOnboardingVendor(catalog.rawValue, key: key, instance: saved?.instanceId)
        try Task.checkCancellation()
        guard result.status == "ok" || result.status == "noCredit" && catalog != .opencode else {
          problem = result.status == "wrongKey" ? "The vendor refused that API key." : "The vendor is unavailable for this account."
          return
        }
        let choice = VendorChoice(result, saved: saved)
        plan = choice.plan
        models = choice.models
        checked = result
      }
    }

    private func save() {
      work(saved == nil ? "Couldn’t add these models. Try again." : "Couldn’t save the changes. Try again.") { server in
        try await server.saveOnboardingVendor(catalog.rawValue, key: key, models: models, plan: plan,
          instance: saved?.instanceId, planChanged: saved?.plan != nil && saved?.plan != plan)
        if !Task.isCancelled { close() }
      }
    }
  }
#endif

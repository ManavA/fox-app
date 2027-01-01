#if !FOX_STORE
  import FoxKit
  import SwiftUI

  enum OnboardingAgentCatalog: String, Identifiable {
    case openrouter, deepseek, opencode, registry, dsh

    var id: String { rawValue }
    @MainActor var title: String { self == .opencode ? NativeStrings.text("OpenCode models") : name }
    var name: String {
      switch self {
      case .openrouter: "OpenRouter"
      case .deepseek: "DeepSeek"
      case .opencode: "OpenCode"
      case .dsh: "DeepSeek Harness (dsh)"
      case .registry: "ACP Registry"
      }
    }
    var keyPage: String? {
      switch self {
      case .openrouter: "https://openrouter.ai/settings/keys"
      case .deepseek, .dsh: "https://platform.deepseek.com/api_keys"
      case .opencode: "https://opencode.ai/docs/console/api/#personal-api-keys"
      case .registry: nil
      }
    }
    var creditPage: String? {
      switch self {
      case .openrouter: "https://openrouter.ai/settings/credits"
      case .deepseek, .dsh: "https://platform.deepseek.com/top_up"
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
      self.init(plan: plan, models: !kept.isEmpty ? kept : saved?.models.isEmpty == false ? [] : Self.first(offered, plan: plan))
    }

    /// A short list starts whole, a long one with the quick model of the plan.
    static func first(_ offered: [String], plan: String?) -> [String] {
      if offered.count <= 4 { return offered }
      return plan != nil && offered.contains(flash) ? [flash] : []
    }

    static let flash = "deepseek-v4.1-flash"

    /// How much a model can read and what it costs, as far as the vendor says.
    @MainActor static func detail(_ model: OnboardingVendor.Model, plan: String?) -> String {
      let locale = Locale(identifier: NativeStrings.resolvedLanguage)
      func dollars(_ value: Double) -> String {
        value.formatted(.currency(code: "USD").presentation(.narrow).precision(.fractionLength(2...(value != 0 && value < 0.1 ? 4 : 2))).locale(locale))
      }
      var parts = [String]()
      if let size = model.contextWindowTokens {
        let text = size.formatted(.number.notation(.compactName).precision(.fractionLength(0...(size < 1_000_000 ? 0 : 1))).locale(locale))
        parts.append(said("%1$@ context", text))
      }
      if plan == "go" { parts.append(NativeStrings.text("Included in Go")) }
      else if let input = model.inputPrice, let output = model.outputPrice {
        parts.append(input == 0 && output == 0 ? NativeStrings.text("Free")
          : said("%1$@ in, %2$@ out per million tokens", dollars(input), dollars(output)))
      }
      return parts.joined(separator: " · ")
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
    let install: ((SetupCommand, String) -> Void)?
    let close: () -> Void
    @State private var key = ""
    @State private var query = ""
    @State private var plan: String?
    @State private var checked: OnboardingVendor?
    @State private var models = [String]()
    @State private var registry = [OnboardingRegistryAgent]()
    @State private var selectedAgent: OnboardingRegistryAgent?
    @State private var harness: DeepSeekHarnessSetup?
    @State private var harnessNeedsCredit = false
    @State private var problem: String?
    @State private var operation: Task<Void, Never>?

    init(catalog: OnboardingAgentCatalog, server: RemoteServer?, saved: SavedVendor? = nil, checked: OnboardingVendor? = nil,
      checkedHarness: DeepSeekHarnessSetup? = nil, install: ((SetupCommand, String) -> Void)? = nil,
      close: @escaping () -> Void) {
      self.install = install
      (self.catalog, self.server, self.saved, self.close) = (catalog, server, saved, close)
      _harness = State(initialValue: checkedHarness)
      guard let checked else { return }
      let choice = VendorChoice(checked, saved: saved)
      _checked = State(initialValue: checked)
      _plan = State(initialValue: choice.plan)
      _models = State(initialValue: choice.models)
    }

    var body: some View {
      VStack(alignment: .leading, spacing: 14) {
        Text(catalog.title).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
        if catalog == .registry { registryBody }
        else if catalog == .dsh { harnessBody }
        else { vendorBody }
        if saved != nil { Text(NativeStrings.text(AgentSignInWords.savingStops)).foregroundStyle(.secondary) }
        if let problem { SignInProblem(text: problem) }
        HStack {
          if operation != nil { ProgressView().controlSize(.small).accessibilityLabel("Working") }
          Spacer()
          Button(NativeStrings.text(harnessNeedsCredit ? "Done" : "Cancel"), action: close).keyboardShortcut(.cancelAction)
          if catalog == .dsh {
            if !harnessNeedsCredit {
              let ready = harness?.status == "ok"
              Button(NativeStrings.text(ready ? "Add" : "Check Again")) {
                if ready { saveHarness() } else { checkHarness() }
              }
              .disabled(server == nil || operation != nil
                || (ready && key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                  && harness?.hasKey != true && harness?.hasAccount != true))
              .keyboardShortcut(.defaultAction)
            }
          } else if catalog == .registry, let selectedAgent {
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
        if catalog == .dsh { checkHarness() }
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

    private static let harnessInstall = "npm install -g @deepseek-ai/dsh"

    @ViewBuilder private var harnessBody: some View {
      if harnessNeedsCredit {
        note("The key works, but this account has no credit. Chats get no answer until you add some.")
        link("Add credit", catalog.creditPage)
      } else if let harness {
        switch harness.status {
        case "ok":
          if let version = harness.version {
            Text(NativeStrings.text("Installed") + " · " + version).foregroundStyle(.secondary)
          }
          if harness.hasAccount == true {
            note("You’re signed in. No key is needed.")
          } else {
            Text(NativeStrings.format("Run %@ in a terminal to sign in, or enter an API key.", "dsh web"))
              .foregroundStyle(.secondary)
            Button(NativeStrings.text("Check Again"), action: checkHarness).disabled(operation != nil)
          }
          SecureField(NativeStrings.text("API key"), text: $key)
          link("Get a key", catalog.keyPage)
        default:
          if harness.status == "tooOld", let version = harness.version {
            Text(NativeStrings.format("Version %@ on this computer is too old.", version)).foregroundStyle(.secondary)
          } else if harness.status == "notStarting" {
            note("The agent is installed but couldn’t start.")
          } else { note("Not installed") }
          if let install {
            Text(Self.harnessInstall).font(.system(.body, design: .monospaced)).textSelection(.enabled)
            Button(NativeStrings.text("Install")) {
              close()
              install(SetupCommand(text: Self.harnessInstall, reportsExit: true), catalog.title)
            }
            .disabled(operation != nil)
          } else {
            Text(NativeStrings.format(AgentSignInWords.onThatComputer, Self.harnessInstall))
              .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
          }
        }
      }
    }

    private func checkHarness() {
      work("Couldn’t load agents. Try again.") { server in
        harness = try await server.checkDeepSeekHarness()
      }
    }

    private func saveHarness() {
      work("Couldn’t save the changes. Try again.") { server in
        let typed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let noCredit = try await server.addDeepSeekHarness(key: typed.isEmpty ? nil : typed)
        guard !Task.isCancelled else { return }
        key = ""
        if noCredit { harnessNeedsCredit = true } else { close() }
      }
    }

    @ViewBuilder private var vendorBody: some View {
      if let checked {
        if checked.status == "noCredit" {
          Text(NativeStrings.text(catalog == .openrouter ? "The key works, but this account has no credit. Only free models answer until you add some."
            : "The key works, but this account has no credit. Chats get no answer until you add some."))
            .fixedSize(horizontal: false, vertical: true)
          link("Add credit", catalog.creditPage)
        }
        if plan == nil, saved?.plan != nil {
          note("Choose a new plan to use this key. Your saved key stays in use until you save.")
        }
        if let plans = checked.plans, plans.count > 1 || !plans.isEmpty && plan == nil {
          Picker(NativeStrings.text("Plan"), selection: SwiftUI.Binding(get: { plan }, set: { picked in
            plan = picked
            models = VendorChoice.first(VendorChoice.offered(checked, plan: picked, first: []).map(\.slug), plan: picked)
          })) {
            ForEach(plans, id: \.plan) { plan in
              Text(NativeStrings.text(plan.plan == "go" ? "Go subscription" : "Pay as you go")).tag(Optional(plan.plan))
            }
          }
          .pickerStyle(.radioGroup)
        }
        let available = VendorChoice.offered(checked, plan: plan, first: saved?.models ?? [])
        let found = available.filter { query.isEmpty || $0.name.localizedStandardContains(query) || $0.slug.localizedStandardContains(query) }
        if plan == "go" {
          note("If Use balance is on in OpenCode Console, requests after your Go limit use workspace credit.")
          if ![VendorChoice.flash, "deepseek-v4-pro"].allSatisfy({ slug in available.contains { $0.slug == slug } }) {
            note("For DeepSeek V4.1 Flash and V4 Pro on Go, open OpenCode Settings, Privacy, Regions and select Global.")
          }
        }
        if let saved, !saved.models.isEmpty, plan == saved.plan, !available.contains(where: { saved.models.contains($0.slug) }) {
          Text(NativeStrings.text(AgentSignInWords.lostModels)).fixedSize(horizontal: false, vertical: true)
        }
        if plan != nil || (checked.plans ?? []).isEmpty {
          Text(models.first.flatMap { slug in available.first { $0.slug == slug } }.map { said("New chats start with %1$@. You can switch in the chat.", $0.name) }
            ?? NativeStrings.text("Pick the models you want in the model picker. The first one you pick starts new chats."))
            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          if available.count > 8 { LiteralSearchBox(NativeStrings.text("Search models…"), text: $query) }
          if found.isEmpty { note(available.isEmpty ? "No models are available on this plan." : "No models match your search.") }
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
              ForEach(found) { model in
                Toggle(isOn: SwiftUI.Binding(get: { models.contains(model.slug) }, set: { selected in
                  if selected { models.append(model.slug) }
                  else { models.removeAll { $0 == model.slug } }
                })) {
                  VStack(alignment: .leading, spacing: 2) {
                    Text(model.name)
                    let detail = VendorChoice.detail(model, plan: plan)
                    if !detail.isEmpty { Text(detail).font(.callout).foregroundStyle(.secondary) }
                  }
                }
              }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          .frame(height: 210)
        }
        Button(NativeStrings.text("Change key")) { self.checked = nil; models.removeAll(); query = "" }
      } else {
        Text(said(saved == nil ? "Use your own API key to connect %1$@ on this computer." : AgentSignInWords.changeVendor, catalog.name))
          .foregroundStyle(.secondary)
        SecureField(NativeStrings.text("API key"), text: $key,
          prompt: Text(NativeStrings.text(saved == nil ? "API key" : "Leave empty to keep the saved key")))
        link("Get a key", catalog.keyPage)
      }
    }

    private func note(_ text: String) -> some View {
      Text(NativeStrings.text(text)).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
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

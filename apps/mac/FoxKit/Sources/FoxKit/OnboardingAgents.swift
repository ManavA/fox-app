import Foundation

#if !FOX_STORE
  package struct OnboardingVendor: Decodable, Sendable {
    package struct Model: Decodable, Sendable, Identifiable {
      package let slug, name: String
      package let contextWindowTokens, inputPrice, outputPrice: Double?
      package var id: String { slug }
    }
    package struct Plan: Decodable, Sendable {
      package let plan: String
      package let models: [Model]
    }
    package let status: String
    package let models: [Model]
    package let plan: String?
    package let plans: [Plan]?
  }

  /// What an added vendor uses now. The key itself never leaves the server.
  package struct SavedVendor: Sendable, Equatable {
    package let instanceId, vendor: String
    package let plan: String?
    package let models: [String]
    package init(instanceId: String, vendor: String, plan: String?, models: [String]) {
      self.instanceId = instanceId
      self.vendor = vendor
      self.plan = plan
      self.models = models
    }
  }

  package struct OnboardingRegistryAgent: Decodable, Sendable, Identifiable {
    package let id, name, version, description, distribution, integrity: String
  }

  extension RemoteServer {
    package func savedVendor(_ id: String) async throws -> SavedVendor? {
      struct Settings: Decodable, Sendable { let providerInstances: [String: [String: JSONValue]] }
      let settings: Settings = try await read("server.getSettings", [String: String]())
      guard case .object(let config) = settings.providerInstances[id]?["config"], case .string(let vendor) = config["vendor"] else { return nil }
      var plan: String?
      if case .string(let saved) = config["vendorPlan"] { plan = saved }
      var models = [String]()
      if case .array(let saved) = config["vendorModels"] {
        models = saved.compactMap {
          if case .object(let model) = $0, case .string(let slug) = model["slug"] { slug } else { nil }
        }
      }
      return SavedVendor(instanceId: id, vendor: vendor, plan: plan, models: models)
    }

    /// With an instance, an empty key keeps the saved one.
    package func checkOnboardingVendor(_ vendor: String, key: String, instance: String? = nil) async throws -> OnboardingVendor {
      var input = ["vendor": vendor]
      input["instanceId"] = instance
      if instance == nil || !key.isEmpty { input["key"] = key }
      return try await read("server.checkModelVendor", input)
    }

    package func saveOnboardingVendor(
      _ vendor: String, key: String, models: [String], plan: String?, instance: String? = nil, planChanged: Bool = false
    ) async throws {
      struct Input: Encodable {
        let vendor: String
        let instanceId, key: String?
        let models: [String]
        let plan: String?
        let confirmPlanChange: Bool?
      }
      try await link.call("server.saveModelVendor", Input(
        vendor: vendor, instanceId: instance, key: instance != nil && key.isEmpty ? nil : key, models: models, plan: plan,
        confirmPlanChange: planChanged ? true : nil))
    }

    package func searchOnboardingRegistry(_ query: String) async throws -> [OnboardingRegistryAgent] {
      struct Results: Decodable, Sendable { let agents: [OnboardingRegistryAgent] }
      let results: Results = try await read("server.searchAcpRegistry",
        ["query": String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))])
      return results.agents
    }

    package func addOnboardingRegistryAgent(_ agent: OnboardingRegistryAgent) async throws {
      struct Input: Encodable {
        struct Mutation: Encodable {
          struct Instance: Encodable {
            let driver = "acpRegistry"
            let enabled = true
            let displayName: String
            let config: [String: String]
          }
          let operation = "create"
          let instanceId: String
          let instance: Instance
        }
        let patch: [String: String] = [:]
        let providerInstanceMutation: Mutation
      }
      try await link.call("server.prepareAcpRegistryAgent", ["agentId": agent.id])
      try Task.checkCancellation()
      try await link.call("server.updateSettings",
        Input(providerInstanceMutation: .init(instanceId: "acp-" + UUID().uuidString.lowercased(),
          instance: .init(displayName: agent.name,
            config: ["agentId": agent.id, "distribution": "auto"]))))
    }
  }
#endif

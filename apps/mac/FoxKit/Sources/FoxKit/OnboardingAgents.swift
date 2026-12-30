import Foundation

#if !FOX_STORE
  package struct OnboardingVendor: Decodable, Sendable {
    package struct Model: Decodable, Sendable, Identifiable {
      package let slug, name: String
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

  package struct OnboardingRegistryAgent: Decodable, Sendable, Identifiable {
    package let id, name, version, description, distribution, integrity: String
  }

  extension RemoteServer {
    package func checkOnboardingVendor(_ vendor: String, key: String) async throws -> OnboardingVendor {
      try await read("server.checkModelVendor", ["vendor": vendor, "key": key])
    }

    package func saveOnboardingVendor(
      _ vendor: String, key: String, models: [String], plan: String?
    ) async throws {
      struct Input: Encodable {
        let vendor, key: String
        let models: [String]
        let plan: String?
      }
      try await link.call("server.saveModelVendor", Input(vendor: vendor, key: key, models: models, plan: plan))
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

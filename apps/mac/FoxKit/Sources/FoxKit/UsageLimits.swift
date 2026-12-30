import Foundation

package struct NativeUsageSource: Decodable, Sendable {
  package struct Account: Decodable, Sendable {
    package let id, driver: String
    package let models: [String]?
    package let usageLimits: Provider.UsageLimits
  }

  package struct Quota: Decodable, Sendable {
    package let label, providerInstanceId: String?
    package let windows: [Provider.UsageLimits.Window]
  }

  package let kind, label: String
  package let origin: String?
  package let accounts: [Account]
  package let quotaAccounts: [Quota]?
}

extension RemoteServer {
  package func usageLimitSources() -> AsyncThrowingStream<[NativeUsageSource], Error> {
    struct Event: Decodable {
      struct Config: Decodable { let usageLimitSources: [NativeUsageSource]? }
      struct Payload: Decodable { let sources: [NativeUsageSource] }
      let type: String
      let config: Config?
      enum CodingKeys: String, CodingKey { case type, config, payload }
      let sources: [NativeUsageSource]?

      init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        type = try fields.decode(String.self, forKey: .type)
        config = type == "snapshot" ? try fields.decode(Config.self, forKey: .config) : nil
        sources = type == "usageLimitSourcesUpdated" ? try fields.decode(Payload.self, forKey: .payload).sources : nil
      }
    }
    return setupStream("subscribeServerConfig",
      SetupInput(omitKeybindings: true, usageLimitSources: true, workspaceSnapshotsOnDemand: true,
        providerCatalogsOnDemand: true)
    ) { frame in
      try JSONDecoder().decode(Chunk<Event>.self, from: frame).values.compactMap {
        $0.sources ?? $0.config?.usageLimitSources
      }
    }
  }
}

import Foundation

/// A server knows its agents before it knows their models. The rest follows here.
package enum ProviderUpdate: Decodable, Sendable {
  case providers([Provider])
  case settings(WorkspaceLaunchSettings)
  case other

  private struct List: Decodable { let providers: [Provider] }
  private struct Settings: Decodable { let settings: WorkspaceLaunchSettings }
  private enum CodingKeys: CodingKey { case type, config, payload }

  package init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    switch try fields.decode(String.self, forKey: .type) {
    case "snapshot": self = .providers(try fields.decode(List.self, forKey: .config).providers)
    case "providerStatuses": self = .providers(try fields.decode(List.self, forKey: .payload).providers)
    case "settingsUpdated":
      self = (try? fields.decode(Settings.self, forKey: .payload)).map { .settings($0.settings) } ?? .other
    default: self = .other
    }
  }
}

extension RemoteServer {
  package func providerUpdates() -> AsyncThrowingStream<ProviderUpdate, Error> {
    setupStream("subscribeServerConfig", SetupInput(omitKeybindings: true)) { frame in
      try JSONDecoder().decode(Chunk<ProviderUpdate>.self, from: frame).values
    }
  }
}

extension Provider {
  /// Whether menus and message boxes show the same for both.
  package func offersSame(as other: Provider) -> Bool {
    instanceId == other.instanceId && displayName == other.displayName && models == other.models
      && status == other.status && auth?.status == other.auth?.status && installed == other.installed
      && enabled == other.enabled && availability == other.availability && modelsRetained == other.modelsRetained
      && skills == other.skills && slashCommands == other.slashCommands
      && workspaceSnapshots == other.workspaceSnapshots
  }
}

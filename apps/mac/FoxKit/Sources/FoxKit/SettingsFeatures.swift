import Foundation

package enum VoiceModelAction: String, Sendable {
  case download, select, cancel, remove
}

package struct VoiceModelCatalog: Codable, Sendable {
  package struct Model: Codable, Sendable {
    package let id, name, description, state: String
    package let size: Double
    package let active, supportsTranslation: Bool
    package var downloaded: Double?
    package var languages: [String]?
    package var supportsLanguageDetection: Bool?
  }
  package let models: [Model]
}

package struct SecretProviderEntry: Decodable, Sendable {
  package struct Configuration: Decodable, Sendable { package let account: String }
  package let kind, label: String
  package let config: Configuration?

  package init(label: String, account: String) {
    kind = "one_password"
    self.label = label
    config = Configuration(account: account)
  }

  package init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    kind = try fields.decode(String.self, forKey: .kind)
    label = try fields.decode(String.self, forKey: .label)
    config =
      kind == "one_password"
      ? try fields.decodeIfPresent(Configuration.self, forKey: .config) : nil
  }

  private enum CodingKeys: String, CodingKey { case kind, label, config }
}

package struct SettingsExperiments: Decodable, Sendable {
  package enum Flag: String, CaseIterable, Sendable {
    case guestSharingEnabled, workflowsEnabled, backgroundCompactionEnabled
    case fastWorktreeCheckout, deleteOldToolCalls
  }

  private let guestSharingEnabled, workflowsEnabled, backgroundCompactionEnabled: Bool
  private let fastWorktreeCheckout, deleteOldToolCalls: Bool

  package func enabled(_ flag: Flag) -> Bool {
    switch flag {
    case .guestSharingEnabled: guestSharingEnabled
    case .workflowsEnabled: workflowsEnabled
    case .backgroundCompactionEnabled: backgroundCompactionEnabled
    case .fastWorktreeCheckout: fastWorktreeCheckout
    case .deleteOldToolCalls: deleteOldToolCalls
    }
  }
}

package struct BrowserHostSettings: Decodable, Sendable {
  package enum Flag: String, Sendable {
    case enableAgentBrowserAccess, enableAgentDeviceAccess, enablePreviewTunnel
  }
  package let enableAgentBrowserAccess, enableAgentDeviceAccess, enablePreviewTunnel: Bool?
}

extension RemoteServer {
  package func settingsBrowserHost() async throws -> BrowserHostSettings {
    try await read("server.getSettings", [String: String]())
  }

  package func setSettingsBrowserFlag(_ flag: BrowserHostSettings.Flag, enabled: Bool) async throws
  {
    struct Input: Encodable, Sendable { let patch: [String: Bool] }
    try await link.call("server.updateSettings", Input(patch: [flag.rawValue: enabled]))
  }

  package func previewTunnelAllowed() async throws -> Bool {
    struct Config: Decodable, Sendable {
      struct Policy: Decodable, Sendable {
        struct Limits: Decodable, Sendable { let previewTunnel: Bool? }
        let limits: Limits?
      }
      let managedPolicy: Policy?
      let settings: BrowserHostSettings
    }
    let config: Config = try await read("server.getConfig", [String: String]())
    return config.settings.enablePreviewTunnel == true
      && config.managedPolicy?.limits?.previewTunnel != false
  }

  package func settingsVoiceModels(action: VoiceModelAction? = nil, id: String? = nil) async throws
    -> VoiceModelCatalog
  {
    try await link.voiceModels(action: action, id: id)
  }

  package func settingsCleanupModel() async throws -> FoxModel? {
    struct Settings: Decodable, Sendable { let speechPostProcessingModelSelection: FoxModel? }
    let result: Settings = try await read("server.getSettings", [String: String]())
    return result.speechPostProcessingModelSelection
  }

  package func updateSettingsCleanupModel(_ model: FoxModel?) async throws {
    struct Input: Encodable, Sendable { let patch: [String: FoxModel?] }
    try await link.call(
      "server.updateSettings", Input(patch: ["speechPostProcessingModelSelection": model]))
  }

  package func settingsSecretProviders() async throws -> [String: SecretProviderEntry]? {
    struct Config: Decodable, Sendable {
      struct Settings: Decodable, Sendable { let secretProviders: [String: SecretProviderEntry]? }
      let secretProviderSettings: Bool?
      let settings: Settings
    }
    let result: Config = try await read("server.getConfig", [String: String]())
    return result.secretProviderSettings == true ? result.settings.secretProviders ?? [:] : nil
  }

  package func updateSettingsSecretProvider(_ id: String, entry: SecretProviderEntry?) async throws
  {
    struct Input: Encodable, Sendable {
      let patch: [String: [String: Entry?]]
      struct Entry: Encodable, Sendable {
        let kind, label: String
        let config: [String: String]
      }
    }
    let encoded = entry.flatMap { entry in
      entry.config.map {
        Input.Entry(kind: entry.kind, label: entry.label, config: ["account": $0.account])
      }
    }
    try await link.call("server.updateSettings", Input(patch: ["secretProviders": [id: encoded]]))
  }

  package func settingsExperiments() async throws -> SettingsExperiments {
    try await read("server.getSettings", [String: String]())
  }

  package func updateSettingsExperiment(_ flag: SettingsExperiments.Flag, on: Bool) async throws {
    struct Input: Encodable, Sendable { let patch: [String: Bool] }
    try await link.call("server.updateSettings", Input(patch: [flag.rawValue: on]))
  }
}

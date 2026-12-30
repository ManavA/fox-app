import Foundation

package enum GeneralTelemetryTier: String, Codable, CaseIterable, Sendable {
  case off, minimal, full

  package var title: String { rawValue.capitalized }

  package var description: String {
    switch self {
    case .off: "Sends no usage data, error reports or diagnostics."
    case .minimal: "Sends basic usage data to the configured collector."
    case .full: "Also sends error reports, performance data and custom model names."
    }
  }

  package func raises(_ current: Self) -> Bool {
    switch (self, current) {
    case (.full, .off), (.full, .minimal), (.minimal, .off): true
    default: false
    }
  }
}

package struct GeneralHostConfiguration: Decodable, Sendable, Equatable {
  package struct Telemetry: Decodable, Sendable, Equatable {
    package let effectiveTier, configuredTier: GeneralTelemetryTier
    package let lockedBy: String?
    package let paused: Bool?

    package var note: String? {
      switch lockedBy {
      case "managed_policy": "Set by your organization."
      case .some: "Set on that computer, outside Fox."
      case nil: paused == true ? "Paused until its login shell answers" : nil
      }
    }
  }

  package struct SuperAgent: Decodable, Sendable, Equatable {
    package let on: Bool
    package let availability: String
    package let untilQuit: Bool?

    package func canChange(local: Bool, settings: Bool, operate: Bool) -> Bool {
      on ? operate : local && settings && availability == "ready"
    }
  }

  package struct TelemetryChoice: Decodable, Sendable, Equatable {
    package let telemetryTier: GeneralTelemetryTier?
    package let telemetryTierUpdatedAt: String?
  }

  package let telemetryChoice: TelemetryChoice?
  package let telemetryNeedsReload: Bool
  package let telemetry: Telemetry?
  package let superAgent: SuperAgent?

  private enum CodingKeys: String, CodingKey { case telemetry, observability, superAgent, settings, telemetryTier, telemetryTierUpdatedAt }
  private struct Observability: Decodable { let telemetry: Telemetry? }

  package init(from decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    telemetry = try fields.decodeIfPresent(Telemetry.self, forKey: .telemetry)
      ?? fields.decodeIfPresent(Observability.self, forKey: .observability)?.telemetry
    telemetryChoice = try fields.decodeIfPresent(TelemetryChoice.self, forKey: .settings)
    telemetryNeedsReload = false
    superAgent = try fields.decodeIfPresent(SuperAgent.self, forKey: .superAgent)
  }

  fileprivate init(patch decoder: Decoder) throws {
    let fields = try decoder.container(keyedBy: CodingKeys.self)
    telemetry = try fields.decodeIfPresent(Telemetry.self, forKey: .telemetry)
    superAgent = try fields.decodeIfPresent(SuperAgent.self, forKey: .superAgent)
    // A sparse patch can omit either field. Fetch a complete settings snapshot for a new choice.
    telemetryChoice = nil
    telemetryNeedsReload = fields.contains(.telemetryTier) || fields.contains(.telemetryTierUpdatedAt)
  }

  package init(telemetry: Telemetry?, superAgent: SuperAgent?, telemetryChoice: TelemetryChoice? = nil) {
    self.telemetry = telemetry
    self.telemetryChoice = telemetryChoice
    telemetryNeedsReload = false
    self.superAgent = superAgent
  }

}

extension RemoteServer {
  package func generalHostConfiguration() async throws -> GeneralHostConfiguration {
    try await read(Wire.config, [String: String]())
  }

  package func observeGeneralHostConfiguration() -> AsyncThrowingStream<GeneralHostConfiguration, Error> {
    struct Event: Decodable {
      let config: GeneralHostConfiguration?
      enum CodingKeys: String, CodingKey { case type, config, payload }
      init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        config = switch try fields.decode(String.self, forKey: .type) {
        case "snapshot": try fields.decode(GeneralHostConfiguration.self, forKey: .config)
        case "settingsUpdated": try fields.decode(GeneralHostConfiguration.self, forKey: .payload)
        case "settingsPatched":
          try GeneralHostConfiguration(patch: fields.superDecoder(forKey: .payload))
        default: nil
        }
      }
    }
    return setupStream("subscribeServerConfig",
      SetupInput(workspaceSnapshotsOnDemand: true, providerCatalogsOnDemand: true)
    ) { frame in
      try JSONDecoder().decode(Chunk<Event>.self, from: frame).values.compactMap(\.config)
        .filter { $0.telemetry != nil || $0.superAgent != nil || $0.telemetryChoice != nil || $0.telemetryNeedsReload }
    }
  }

  package func generalComputerPermissionsMissing() async throws -> Bool {
    struct Status: Decodable {
      struct Permission: Decodable { let granted: Bool }
      let availability: String
      let permissions: [Permission]
    }
    let status: Status = try await read("computerControl.status", [String: String]())
    return status.availability == "ready" && status.permissions.contains { !$0.granted }
  }

  package func setGeneralTelemetry(
    _ tier: GeneralTelemetryTier, updatedAt: String, raise: Bool, syncing: Bool = false
  ) async throws -> GeneralHostConfiguration.Telemetry {
    struct Input: Encodable {
      let tier: GeneralTelemetryTier
      let updatedAt: String
      let raise: Bool?
      let source: String?
    }
    return try await read("server.setTelemetryTier", Input(tier: tier, updatedAt: updatedAt, raise: raise ? true : nil,
      source: syncing ? "fleet_sync" : nil))
  }
}

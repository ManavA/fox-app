import Foundation

package struct AppearanceTerminalSettings: Codable, Equatable, Sendable {
  package var terminalCommandMarks: Bool?
  package var terminalInputHighlighting: Bool?
  package var terminalHistoryLines: Int?

  package init(
    terminalCommandMarks: Bool? = nil, terminalInputHighlighting: Bool? = nil,
    terminalHistoryLines: Int? = nil
  ) {
    self.terminalCommandMarks = terminalCommandMarks
    self.terminalInputHighlighting = terminalInputHighlighting
    self.terminalHistoryLines = terminalHistoryLines
  }

  package static let defaults = Self(
    terminalCommandMarks: true, terminalInputHighlighting: true, terminalHistoryLines: 5_000)
}

package protocol AppearanceTerminalHost: Sendable {
  func appearanceTerminalSettings() async throws -> AppearanceTerminalSettings
  func updateAppearanceTerminalSettings(_ patch: AppearanceTerminalSettings) async throws -> AppearanceTerminalSettings
}

extension RemoteServer: AppearanceTerminalHost {
  package func appearanceTerminalSettings() async throws -> AppearanceTerminalSettings {
    try await read("server.getSettings", [String: String]())
  }

  package func updateAppearanceTerminalSettings(
    _ patch: AppearanceTerminalSettings
  ) async throws -> AppearanceTerminalSettings {
    struct Update: Encodable, Sendable { let patch: AppearanceTerminalSettings }
    return try await read("server.updateSettings", Update(patch: patch))
  }
}

package struct AppearanceTerminalPolicy: Decodable, Equatable, Sendable {
  package let organization: String
  package let lockedSettings: [String]

  package func locks(_ key: String) -> Bool {
    lockedSettings.contains { $0 == key || key.hasPrefix($0 + ".") || $0.hasPrefix(key + ".") }
  }
}

extension RemoteServer {
  package func appearanceTerminalPolicy() async throws -> AppearanceTerminalPolicy? {
    struct Config: Decodable, Sendable { let managedPolicy: AppearanceTerminalPolicy? }
    let config: Config = try await read(Wire.config, [String: String]())
    return config.managedPolicy
  }
}

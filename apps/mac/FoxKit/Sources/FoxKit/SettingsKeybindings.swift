import Foundation

package struct SettingsKeybindings: Decodable, Sendable {
  package let keybindings: [Rule]
  package let keybindingsConfigPath: String?
  package let availableEditors: [String]?
  package let issues: [Issue]?

  package struct Issue: Decodable, Sendable { package let message: String }

  package func fillingMetadata(from previous: SettingsKeybindings?) -> Self {
    Self(keybindings: keybindings, keybindingsConfigPath: keybindingsConfigPath ?? previous?.keybindingsConfigPath,
      availableEditors: availableEditors ?? previous?.availableEditors, issues: issues)
  }

  package struct Rule: Decodable, Sendable {
    package let command: String
    package let shortcut: Shortcut
    package let whenAst: Condition?
  }

  package struct Shortcut: Decodable, Sendable {
    package let key: String
    package let metaKey, ctrlKey, shiftKey, altKey, modKey: Bool

    package var source: String {
      [(modKey, "mod"), (metaKey, "meta"), (ctrlKey, "ctrl"), (altKey, "alt"), (shiftKey, "shift")]
        .compactMap { $0.0 ? $0.1 : nil }.joined(separator: "+").withKey(key == " " ? "space" : key == "escape" ? "esc" : key)
    }
  }

  package indirect enum Condition: Decodable, Sendable {
    case identifier(String), not(Condition), and(Condition, Condition), or(Condition, Condition)

    private enum CodingKeys: String, CodingKey { case type, name, node, left, right }
    private enum Kind: String, Decodable { case identifier, not, and, or }

    package init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      switch try c.decode(Kind.self, forKey: .type) {
      case .identifier: self = .identifier(try c.decode(String.self, forKey: .name))
      case .not: self = .not(try c.decode(Self.self, forKey: .node))
      case .and:
        self = .and(try c.decode(Self.self, forKey: .left), try c.decode(Self.self, forKey: .right))
      case .or:
        self = .or(try c.decode(Self.self, forKey: .left), try c.decode(Self.self, forKey: .right))
      }
    }

    package var source: String {
      switch self {
      case .identifier(let name): name
      case .not(let node): "!" + node.source
      case .and(let left, let right): "(" + left.source + " && " + right.source + ")"
      case .or(let left, let right): "(" + left.source + " || " + right.source + ")"
      }
    }

    package func matches(_ context: [String: Bool]) -> Bool {
      switch self {
      case .identifier("true"): true
      case .identifier(let name): context[name] == true
      case .not(let node): !node.matches(context)
      case .and(let left, let right): left.matches(context) && right.matches(context)
      case .or(let left, let right): left.matches(context) || right.matches(context)
      }
    }
  }

  package struct Target: Encodable, Sendable {
    package let command, key: String
    package let when: String?

    package init(command: String, key: String, when: String?) {
      self.command = command
      self.key = key
      self.when = when
    }
  }
}

private extension String {
  func withKey(_ key: String) -> String { isEmpty ? key : self + "+" + key }
}

extension RemoteServer {
  package func settingsKeybindings() async throws -> SettingsKeybindings {
    try await read("server.getConfig", [String: String]())
  }

  package func observeSettingsKeybindings() -> AsyncThrowingStream<SettingsKeybindings, Error> {
    struct Event: Decodable {
      let config: SettingsKeybindings?
      enum CodingKeys: String, CodingKey { case type, config, payload }
      init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        config = switch try fields.decode(String.self, forKey: .type) {
        case "snapshot": try fields.decode(SettingsKeybindings.self, forKey: .config)
        case "keybindingsUpdated": try fields.decode(SettingsKeybindings.self, forKey: .payload)
        default: nil
        }
      }
    }
    return setupStream("subscribeServerConfig",
      SetupInput(workspaceSnapshotsOnDemand: true, providerCatalogsOnDemand: true)
    ) { frame in
      try JSONDecoder().decode(Chunk<Event>.self, from: frame).values.compactMap(\.config)
    }
  }

  package func saveSettingsKeybinding(
    _ target: SettingsKeybindings.Target, replacing: SettingsKeybindings.Target?
  ) async throws {
    struct Input: Encodable, Sendable {
      let command, key: String
      let when: String?
      let replace: SettingsKeybindings.Target?
    }
    try await link.call("server.upsertKeybinding", Input(
      command: target.command, key: target.key, when: target.when, replace: replacing))
  }

  package func removeSettingsKeybinding(_ target: SettingsKeybindings.Target) async throws {
    try await link.call("server.removeKeybinding", target)
  }

  package func openSettingsKeybindings(_ path: String, editor: String) async throws {
    try await link.call("shell.openInEditor", ["cwd": path, "editor": editor])
  }
}

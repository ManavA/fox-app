import Foundation

package struct PublishedAppearanceTheme: Decodable, Sendable {
  package let id, name, appearance: String
  package let canvas, accent, css: String?
  package let colors: [String: String]?
  package let variants: [String: [String: String]]?
}

extension RemoteServer {
  package func observeAppearanceThemes() -> AsyncThrowingStream<[PublishedAppearanceTheme], Error> {
    setupStream("subscribeServerConfig",
      SetupInput(omitKeybindings: true, environmentThemes: true, workspaceSnapshotsOnDemand: true,
        providerCatalogsOnDemand: true),
      unpack: Self.appearanceThemeUpdates)
  }

  package static func appearanceThemeUpdates(_ frame: Data) throws -> [[PublishedAppearanceTheme]] {
    struct Event: Decodable {
      struct Payload: Decodable { let themes: [PublishedAppearanceTheme] }
      struct Configuration: Decodable {
        struct Environment: Decodable {
          struct Capabilities: Decodable { let environmentThemes: Bool? }
          let capabilities: Capabilities?
        }
        let environment: Environment?
        let environmentThemes: [PublishedAppearanceTheme]?
      }
      let themes: [PublishedAppearanceTheme]?
      enum CodingKeys: String, CodingKey { case type, config, payload }
      init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        switch try data.decode(String.self, forKey: .type) {
        case "environmentThemesUpdated":
          themes = try data.decode(Payload.self, forKey: .payload).themes
        case "snapshot", "compactSnapshot":
          let config = try data.decode(Configuration.self, forKey: .config)
          themes = config.environmentThemes ?? (config.environment?.capabilities?.environmentThemes == true ? nil : [])
        default:
          themes = nil
        }
      }
    }
    return try JSONDecoder().decode(Chunk<Event>.self, from: frame).values.compactMap(\.themes)
  }
}

import AppKit
import FoxKit

/// The editor that opens a file, by the name people know it under.
@MainActor struct EditorChoice: Equatable {
  let id: String
  var name: String { Self.names[id] ?? id.capitalized }

  static let names = ["vscode": "VS Code", "vscode-insiders": "VS Code Insiders", "vscodium": "VSCodium", "idea": "IntelliJ IDEA",
    "clion": "CLion", "datagrip": "DataGrip", "dataspell": "DataSpell", "goland": "GoLand", "phpstorm": "PhpStorm",
    "pycharm": "PyCharm", "rubymine": "RubyMine", "rustrover": "RustRover", "webstorm": "WebStorm"]
  private static var known = [ObjectIdentifier: [String]]()

  static func pick(_ offered: [String]?, favorite: String?) -> EditorChoice? {
    let editors = (offered ?? []).filter { $0 != "finder" && $0 != "file-manager" }
    return (favorite.flatMap { editors.contains($0) ? $0 : nil } ?? editors.first).map(EditorChoice.init)
  }

  static func remembered(_ server: any ProjectFilesReader, favorite: String?) -> EditorChoice? {
    (server as? RemoteServer).flatMap { pick(known[ObjectIdentifier($0)], favorite: favorite) }
  }

  static func offered(_ server: any ProjectFilesReader) -> [EditorChoice] {
    ((server as? RemoteServer).flatMap { known[ObjectIdentifier($0)] } ?? [])
      .filter { $0 != "finder" && $0 != "file-manager" }.map(EditorChoice.init)
  }

  static func ask(_ server: RemoteServer, favorite: String?) async -> EditorChoice? {
    if let offered = try? await server.composerProjectTools().availableEditors { known[ObjectIdentifier(server)] = offered }
    return remembered(server, favorite: favorite)
  }

  static func title(_ choice: EditorChoice?, local: Bool) -> String {
    guard let choice else { return NativeStrings.text(local ? "Open in Editor" : "Open in Editor on Server") }
    return NativeStrings.text(local ? "Open in %@" : "Open in %@ on Server").replacingOccurrences(of: "%@", with: choice.name)
  }
}

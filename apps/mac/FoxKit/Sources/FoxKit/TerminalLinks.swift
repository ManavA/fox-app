import Foundation

package struct TerminalFileLocation: Encodable, Sendable, Equatable {
  package struct Position: Encodable, Sendable, Equatable {
    package let line: Int?
    package let column: Int?
  }

  package let path: String
  package let position: Position?

  package init?(_ candidate: String, cwd: String) {
    let value = candidate.replacingOccurrences(of: #"\((\d+),(\d+)\)$"#,
      with: ":$1:$2", options: .regularExpression)
    let match = value.wholeMatch(of: /(.+?):([1-9][0-9]*)(?::([1-9][0-9]*))?:?/)
    var name = match.map { String($0.1) } ?? value
    position = match.flatMap { match in
      Int(match.2).map { Position(line: $0, column: match.3.flatMap { Int($0) }) }
    }
    if name.hasPrefix("file:///"), let url = URLComponents(string: name),
      url.host?.isEmpty != false, !url.path.isEmpty {
      name = url.path
    }
    guard !name.isEmpty, name != "Node.js", !name.contains("://"),
      !name.hasPrefix("//"), !name.hasPrefix("\\\\"),
      !name.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) })
    else { return nil }
    let windows = cwd.wholeMatch(of: /[A-Za-z]:[\\\/].*/) != nil
    if windows {
      let suffix = name.replacingOccurrences(of: "/", with: "\\")
      path = suffix.wholeMatch(of: /[A-Za-z]:\\.*/) != nil
        ? suffix : cwd + (cwd.hasSuffix("\\") ? "" : "\\") + suffix
    } else if name.hasPrefix("/") || name.hasPrefix("~/") {
      path = name
    } else {
      guard cwd.hasPrefix("/") else { return nil }
      path = (cwd as NSString).appendingPathComponent(name)
    }
    guard path.utf16.count <= 4096 else { return nil }
  }
}

extension RemoteServer {
  package func openTerminalFile(_ candidates: [String], cwd: String, preferredEditor: String?) async throws {
    struct Metadata: Decodable, Sendable {
      struct Entry: Decodable, Sendable { let kind: String }
      let entries: [Entry?]
    }
    struct Input: Encodable, Sendable {
      let cwd, projectRoot, editor: String
      let position: TerminalFileLocation.Position?
    }
    let targets = candidates.prefix(64).compactMap { TerminalFileLocation($0, cwd: cwd) }
    guard !targets.isEmpty else { return }
    let metadata: Metadata = try await read("filesystem.getMetadata", ["paths": targets.map(\.path)])
    guard let target = zip(targets, metadata.entries).first(where: {
      $0.1?.kind == "file" || $0.1?.kind == "directory"
    })?.0 else { return }
    guard let editors = try await composerProjectTools().availableEditors,
      let editor = preferredEditor.flatMap({ editors.contains($0) ? $0 : nil }) ?? editors.first else { return }
    try await link.call("shell.openInEditor", Input(cwd: target.path, projectRoot: cwd,
      editor: editor, position: target.position ?? .init(line: nil, column: nil)))
  }
}
